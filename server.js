// Thin remote MCP wrapper around the Workflowy REST API.
// https://workflowy.com/api-reference/
// Each request carries the caller's own Workflowy API key as its bearer token.
// The key is passed on to Workflowy and is never stored or logged.
// Keep it that way: never log requests, headers, tool arguments, or error messages.
import http from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Marked } from "marked";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const PORT = process.env.PORT || 8080;
const COMMIT = process.env.COMMIT || "unknown";
const API = process.env.WORKFLOWY_API_URL || "https://workflowy.com/api/v1";

// ---------- Workflowy API ----------
async function request(key, method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Workflowy ${res.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : { status: "ok" };
}
const byPriority = (a, b) => a.priority - b.priority;
// Accept a pasted Workflowy link anywhere the API wants a bare ID.
const node = (id) => `/nodes/${encodeURIComponent(id.replace(/^.*#\//, ""))}`;

// The API has no search, and full export is limited to 1 request/minute,
// so keep each key's last export in memory and drop it after a minute.
// Entries are looked up by a hash of the key, so one key can never see another's data.
const cache = new Map();
const TTL = 61_000;
const MAX_NODES = 150_000; // across all cached outlines, to bound memory
async function loadOutline(key) {
  const slot = createHash("sha256").update(key).digest("hex");
  const hit = cache.get(slot);
  if (hit) return hit.data;
  const entry = { size: 0 };
  const drop = () => {
    clearTimeout(entry.timer);
    if (cache.get(slot) === entry) cache.delete(slot);
  };
  entry.drop = drop;
  entry.data = request(key, "GET", "/nodes-export").then(({ nodes }) => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const children = new Map();
    for (const n of nodes) {
      const p = n.parent_id ?? null;
      children.has(p) ? children.get(p).push(n) : children.set(p, [n]);
    }
    for (const list of children.values()) list.sort(byPriority);
    entry.size = nodes.length;
    entry.timer = setTimeout(drop, TTL);
    let total = 0;
    for (const e of cache.values()) total += e.size;
    for (const e of [...cache.values()]) {
      if (total <= MAX_NODES) break;
      if (e === entry || !e.size) continue;
      total -= e.size;
      e.drop();
    }
    return { at: Date.now(), nodes, byId, children };
  });
  cache.set(slot, entry);
  entry.data.catch(drop); // don't keep failures
  return entry.data;
}
const plain = (s) => (s ?? "").replace(/<[^>]+>/g, "");
const isDone = (n) => Boolean(n.completed ?? n.completedAt);
const age = (o) => Math.round((Date.now() - o.at) / 1000);

// ---------- Tools ----------
const id = z.string().min(1).describe("Node ID, 12-character short ID, or Workflowy link");
const parent_id = z.string().min(1).describe(
  'Node ID, short ID, link, shortcut key, "None" (top level), "inbox", "today", "tomorrow", "next_week", "calendar", or a date as YYYY, YYYY-MM, or YYYY-MM-DD');
const position = z.union([z.enum(["top", "bottom"]), z.number().int().min(0)]).optional()
  .describe('"top" (default), "bottom", or a 0-based index');
const layoutMode = z.enum(["bullets", "todo", "h1", "h2", "h3", "code-block", "quote-block"]).optional();
const note = z.string().optional();
const include_completed = z.boolean().default(false);

const READ = { readOnlyHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true };

// The URL decides which tools a client is offered.
const MODES = {
  "/mcp/read-only": (name, annotations) => annotations.readOnlyHint,
  "/mcp": (name) => name !== "delete_node",
  "/mcp/allow-delete": () => true,
};

function buildServer(key, allowed) {
  const wf = (...args) => request(key, ...args);
  const outline = () => loadOutline(key);
  const server = new McpServer({ name: "workflowy", version: "1.0.0" });
  const tool = (name, annotations, description, inputSchema, run) =>
    allowed(name, annotations) && server.registerTool(name, { description, inputSchema, annotations }, async (args) => {
      try {
        const out = await run(args);
        return { content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out) }] };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: e.message }] };
      }
    });

  // Direct API endpoints
  tool("list_targets", READ, "List shortcuts and system targets such as inbox.", {}, () => wf("GET", "/targets"));
  tool("get_node", READ, "Get one node, live.", { id }, (a) => wf("GET", node(a.id)));
  tool("list_children", READ, "List a node's direct children in display order, live. Completed ones are left out unless asked for.",
    { parent_id, include_completed }, async ({ parent_id, include_completed }) => {
      const { nodes } = await wf("GET", `/nodes?${new URLSearchParams({ parent_id })}`);
      const shown = nodes.filter((n) => include_completed || !isDone(n)).sort(byPriority);
      return { nodes: shown, completed_hidden: nodes.length - shown.length || undefined };
    });
  tool("create_node", WRITE,
    "Create a node. Multi-line names create several nodes at once: the first line is the node and later lines become its children. Separate siblings with a blank line. Supports markdown: **bold**, [text](url), # headings, - bullets, - [ ] todos, > quotes.",
    { parent_id, name: z.string().min(1), note, layoutMode, position }, (a) => wf("POST", "/nodes", a));
  tool("update_node", DESTRUCTIVE, "Overwrite a node's name, note, or layout. Omitted fields are unchanged.",
    { id, name: z.string().optional(), note, layoutMode }, ({ id, ...b }) => wf("POST", node(id), b));
  tool("move_node", WRITE, "Move a node, with everything under it, to a new parent.",
    { id, parent_id, position }, ({ id, ...b }) => wf("POST", `${node(id)}/move`, b));
  tool("complete_node", WRITE, "Mark a node complete.", { id }, (a) => wf("POST", `${node(a.id)}/complete`));
  tool("uncomplete_node", WRITE, "Mark a node not complete.", { id }, (a) => wf("POST", `${node(a.id)}/uncomplete`));
  tool("delete_node", DESTRUCTIVE,
    "Permanently delete a node and everything under it. Cannot be undone through the API: confirm with the user first.",
    { id }, (a) => wf("DELETE", node(a.id)));
  tool("create_mirror", WRITE, "Mirror a node under another parent.",
    { id, parent_id: z.string().min(1).describe("Full node ID only"), position: z.enum(["top", "bottom"]).optional() },
    ({ id, ...b }) => wf("POST", `${node(id)}/mirror`, b));
  tool("remove_mirror", DESTRUCTIVE, "Remove a mirror.", { id }, (a) => wf("DELETE", `${node(a.id)}/mirror`));

  // Built on the export endpoint
  tool("search_nodes", READ,
    "Search names and notes across the whole outline. Every word must match. May lag live edits by about a minute.",
    { query: z.string().min(1), include_completed, limit: z.number().int().min(1).max(200).default(30) },
    async ({ query, include_completed, limit }) => {
      const o = await outline();
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = o.nodes.filter((n) => {
        if (!include_completed && isDone(n)) return false;
        const text = `${plain(n.name)} ${plain(n.note)}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
      const path = (n) => {
        const names = [], seen = new Set();
        for (let p = o.byId.get(n.parent_id); p && !seen.has(p.id); p = o.byId.get(p.parent_id)) {
          seen.add(p.id);
          names.unshift(plain(p.name).slice(0, 60));
        }
        return names.join(" > ");
      };
      return {
        total: hits.length, data_age_seconds: age(o),
        results: hits.slice(0, limit).map((n) => ({
          id: n.id, name: n.name, note: n.note || undefined, path: path(n), completed: isDone(n) || undefined })),
      };
    });
  tool("get_tree", READ,
    "Read a node and what's under it as an indented list with IDs. Fills in level by level, so if it hits max_nodes you still get an overview. \"+N\" marks nodes with N more children to read. May lag live edits by about a minute.",
    { id: z.string().min(1).describe('Same values as parent_id; "None" for the whole outline'),
      max_depth: z.number().int().min(1).max(50).default(3).describe("How many levels to show below the node"),
      max_nodes: z.number().int().min(1).max(3000).default(300), include_completed },
    async ({ id, max_depth, max_nodes, include_completed }) => {
      const o = await outline();
      let root = null;
      if (id !== "None") {
        const bare = id.replace(/^.*#\//, "");
        root = o.byId.get(bare) ?? o.nodes.find((n) => n.id.endsWith(bare) && bare.length === 12);
        if (!root) { // shortcut, inbox, or date: resolve through a child
          const { nodes } = await wf("GET", `/nodes?${new URLSearchParams({ parent_id: id })}`);
          if (!nodes.length) return "(no children)";
          root = o.byId.get(nodes[0].parent_id);
          if (!root) throw new Error("That node is newer than the cached outline. Retry in a minute or use list_children.");
        }
      }
      let hidden = 0;
      const kidsOf = (n) => {
        const kids = o.children.get(n?.id ?? null) ?? [];
        const shown = kids.filter((k) => include_completed || !isDone(k));
        hidden += kids.length - shown.length;
        return shown;
      };
      // Pick nodes level by level, then print them in outline order.
      const picked = new Map(); // node -> { shown: its picked children, more: how many were left out }
      let count = root ? 1 : 0;
      for (let level = [root], depth = 0; level.length; depth++) {
        const next = [];
        for (const n of level) {
          const kids = kidsOf(n);
          const shown = depth < max_depth ? kids.slice(0, max_nodes - count) : [];
          count += shown.length;
          picked.set(n, { shown, more: kids.length - shown.length });
          next.push(...shown);
        }
        level = next;
      }
      const lines = [];
      const print = (n, depth) => {
        const { shown, more } = picked.get(n);
        if (n) {
          const box = isDone(n) ? "[x] " : n.data?.layoutMode === "todo" ? "[ ] " : "";
          const noteText = n.note ? ` | note: ${n.note.replace(/\n/g, " / ")}` : "";
          lines.push(`${"  ".repeat(depth)}- ${box}${n.name} (${n.id})${more ? ` +${more}` : ""}${noteText}`);
        }
        shown.forEach((k) => print(k, n ? depth + 1 : 0));
      };
      print(root, 0);
      const info = [`Data age: ${age(o)}s`];
      if (count >= max_nodes) info.push(`Stopped at max_nodes (${max_nodes})`);
      if (!root && picked.get(null).more) info.push(`+${picked.get(null).more} more at the top level`);
      if (hidden) info.push(`${hidden} completed left out`);
      return `${info.join(". ")}\n${lines.join("\n")}`;
    });
  return server;
}

// ---------- Web pages, rendered from the Markdown files in this repository ----------
const REPO = "https://github.com/passcod/workflowy-mcp";
const LOCAL = { "README.md": "/", "PRIVACY.md": "/privacy" };
const marked = new Marked({
  walkTokens(token) { // relative links go to our own pages, or to the file on GitHub
    if (token.type !== "link" || /^(https?:|#)/.test(token.href)) return;
    const [file, anchor] = token.href.split("#");
    token.href = (LOCAL[file] ?? `${REPO}/blob/main/${file}`) + (anchor ? `#${anchor}` : "");
  },
  renderer: {
    heading({ tokens, depth, text }) { // same anchors as GitHub
      const slug = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
      return `<h${depth} id="${slug}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
  },
});
const page = (file, title) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 1rem/1.6 system-ui, sans-serif; max-width: 44rem; margin: 0 auto; padding: 1rem 1.25rem 3rem; overflow-wrap: break-word; }
  nav { display: flex; gap: 1.25rem; }
  h1, h2, h3 { line-height: 1.25; margin-top: 2em; }
  h1 { margin-top: 1em; }
  code { font: .9em ui-monospace, monospace; background: #8882; padding: .1em .3em; border-radius: 4px; }
  pre { background: #8882; padding: 1rem; border-radius: 6px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  table { display: block; overflow-x: auto; border-collapse: collapse; }
  th, td { border: 1px solid #8886; padding: .4rem .7rem; text-align: left; }
  td code { overflow-wrap: anywhere; }
</style>
<nav><a href="/">Home</a> <a href="/privacy">Privacy</a> <a href="${REPO}">Source code</a></nav>
<main>
${marked.parse(readFileSync(new URL(file, import.meta.url), "utf8"))}</main>
</html>
`;
const PAGES = {
  "/": page("README.md", "Workflowy MCP server"),
  "/privacy": page("PRIVACY.md", "Privacy policy: Workflowy MCP server"),
};

// ---------- HTTP ----------
const MAX_BODY = 1_000_000;
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > MAX_BODY) return null;
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

http.createServer(async (req, res) => {
  const send = (code, msg) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(msg));
  const path = req.url.split("?")[0];
  if (path === "/health") return send(200, { ok: true, commit: COMMIT });

  if (Object.hasOwn(PAGES, path)) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, { error: "method not allowed" });
    return res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      "Cache-Control": "public, max-age=300",
    }).end(req.method === "HEAD" ? undefined : PAGES[path]);
  }

  const allowed = Object.hasOwn(MODES, path) && MODES[path];
  if (!allowed) return send(404, { error: "not found" });
  const key = req.headers.authorization?.match(/^Bearer +([\x21-\x7e]{1,512})$/i)?.[1];
  if (!key) return send(401, { error: "Send your Workflowy API key as a bearer token" });
  if (req.method !== "POST") return send(405, { error: "method not allowed" });

  let body;
  try {
    const raw = await readBody(req);
    if (raw === null) {
      res.setHeader("Connection", "close"); // the rest of the body was never read
      return send(413, { error: "request too large" });
    }
    body = JSON.parse(raw);
  } catch {
    return res.headersSent || res.destroyed ? undefined : send(400, { error: "invalid JSON" });
  }

  const server = buildServer(key, allowed); // stateless: a fresh server per request
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (e) {
    console.error("request failed:", e?.name); // the message could contain user data
    if (!res.headersSent) send(500, { error: "internal error" });
  }
}).listen(PORT, "0.0.0.0", () => console.log(`listening on ${PORT}`));
