// Thin remote MCP wrapper around the Workflowy REST API.
// https://workflowy.com/api-reference/
// Each request carries the caller's own Workflowy API key as its bearer token.
// The key is passed on to Workflowy and is never stored or logged.
import http from "node:http";
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const PORT = process.env.PORT || 8080;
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
// so keep each key's last export in memory and refresh it once it is a minute old.
// Entries are looked up by a hash of the key, so one key can never see another's data.
const cache = new Map();
const MAX_CACHED = 5;
async function loadOutline(key) {
  const slot = createHash("sha256").update(key).digest("hex");
  const hit = cache.get(slot);
  if (hit && Date.now() - hit.at < 61_000) return hit.data;
  const data = request(key, "GET", "/nodes-export").then(({ nodes }) => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const children = new Map();
    for (const n of nodes) {
      const p = n.parent_id ?? null;
      children.has(p) ? children.get(p).push(n) : children.set(p, [n]);
    }
    for (const list of children.values()) list.sort(byPriority);
    return { at: Date.now(), nodes, byId, children };
  });
  const entry = { at: Date.now(), data };
  cache.delete(slot);
  cache.set(slot, entry);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  data.catch(() => cache.get(slot) === entry && cache.delete(slot)); // don't keep failures
  return data;
}
const plain = (s) => (s ?? "").replace(/<[^>]+>/g, "");
const isDone = (n) => Boolean(n.completed ?? n.completedAt);
const age = (o) => Math.round((Date.now() - o.at) / 1000);

// ---------- Tools ----------
const id = z.string().min(1).describe("Node ID, 12-character short ID, or Workflowy link");
const parent_id = z.string().min(1).describe(
  'Node ID, short ID, link, shortcut key, "None" (top level), "inbox", "today", "tomorrow", "next_week", "calendar", or a date as YYYY, YYYY-MM or YYYY-MM-DD');
const position = z.union([z.enum(["top", "bottom"]), z.number().int().min(0)]).optional()
  .describe('"top" (default), "bottom", or a 0-based index');
const layoutMode = z.enum(["bullets", "todo", "h1", "h2", "h3", "code-block", "quote-block"]).optional();
const note = z.string().optional();

const READ = { readOnlyHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true };

function buildServer(key) {
  const wf = (...args) => request(key, ...args);
  const outline = () => loadOutline(key);
  const server = new McpServer({ name: "workflowy", version: "1.0.0" });
  const tool = (name, annotations, description, inputSchema, run) =>
    server.registerTool(name, { description, inputSchema, annotations }, async (args) => {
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
  tool("list_children", READ, "List a node's direct children in display order, live.", { parent_id }, async (a) => {
    const { nodes } = await wf("GET", `/nodes?${new URLSearchParams(a)}`);
    return { nodes: nodes.sort(byPriority) };
  });
  tool("create_node", WRITE,
    "Create a node. Multi-line names create several nodes at once: the first line is the node and later lines become its children. Separate siblings with a blank line. Supports markdown: **bold**, [text](url), # headings, - bullets, - [ ] todos, > quotes.",
    { parent_id, name: z.string().min(1), note, layoutMode, position }, (a) => wf("POST", "/nodes", a));
  tool("update_node", DESTRUCTIVE, "Overwrite a node's name, note or layout. Omitted fields are unchanged.",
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
    { query: z.string().min(1), include_completed: z.boolean().default(false), limit: z.number().int().min(1).max(200).default(30) },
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
    "Read a node and everything under it as an indented list with IDs. May lag live edits by about a minute.",
    { id: z.string().min(1).describe('Same values as parent_id; "None" for the whole outline'),
      max_depth: z.number().int().min(1).max(50).default(10), max_nodes: z.number().int().min(1).max(3000).default(500),
      include_completed: z.boolean().default(true) },
    async ({ id, max_depth, max_nodes, include_completed }) => {
      const o = await outline();
      let root = null;
      if (id !== "None") {
        const bare = id.replace(/^.*#\//, "");
        root = o.byId.get(bare) ?? o.nodes.find((n) => n.id.endsWith(bare) && bare.length === 12);
        if (!root) { // shortcut, inbox or date: resolve through a child
          const { nodes } = await wf("GET", `/nodes?${new URLSearchParams({ parent_id: id })}`);
          if (!nodes.length) return "(no children)";
          root = o.byId.get(nodes[0].parent_id);
          if (!root) throw new Error("That node is newer than the cached outline. Retry in a minute or use list_children.");
        }
      }
      const lines = [];
      let cut = false;
      const walk = (n, depth) => {
        if (!include_completed && isDone(n)) return;
        if (lines.length >= max_nodes) { cut = true; return; }
        const box = isDone(n) ? "[x] " : n.data?.layoutMode === "todo" ? "[ ] " : "";
        const noteText = n.note ? ` | note: ${n.note.replace(/\n/g, " / ")}` : "";
        lines.push(`${"  ".repeat(depth)}- ${box}${n.name} (${n.id})${noteText}`);
        const kids = o.children.get(n.id) ?? [];
        if (depth < max_depth) kids.forEach((k) => walk(k, depth + 1));
        else if (kids.length) cut = true;
      };
      if (root) walk(root, 0);
      else (o.children.get(null) ?? []).forEach((n) => walk(n, 0));
      return `Data age: ${age(o)}s${cut ? ". TRUNCATED: raise max_nodes/max_depth or read a smaller branch" : ""}\n${lines.join("\n")}`;
    });
  return server;
}

// ---------- HTTP ----------
http.createServer(async (req, res) => {
  const send = (code, msg) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(msg));
  const path = req.url.split("?")[0];
  if (path === "/health") return send(200, { ok: true });

  if (path !== "/mcp") return send(404, { error: "not found" });
  const key = req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!key) return send(401, { error: "Send your Workflowy API key as a bearer token" });
  if (req.method !== "POST") return send(405, { error: "method not allowed" });

  const server = buildServer(key); // stateless: a fresh server per request
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) send(500, { error: "internal error" });
  }
}).listen(PORT, "0.0.0.0", () => console.log(`listening on ${PORT}`));
