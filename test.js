// Runs the real server against a fake Workflowy API.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const ALICE = "alice-key-DO-NOT-LOG", BOB = "bob-key-DO-NOT-LOG", CAROL = "carol-key-DO-NOT-LOG", BAD = "bad-key-DO-NOT-LOG";
const NOTE = "private-note-DO-NOT-LOG";
const outlines = {
  [ALICE]: [
    { id: "p1", parent_id: null, name: "Work", priority: 1 },
    { id: "c1", parent_id: "p1", name: "Ship report", note: NOTE, priority: 2 },
    { id: "c2", parent_id: "p1", name: "Old report", priority: 1, completedAt: 5 },
  ],
  [BOB]: [],
  [CAROL]: [["a", null], ["b", null], ["done", null], ["a1", "a"], ["a2", "a"], ["b1", "b"], ["a1a", "a1"], ["a1a1", "a1a"], ["a1a1x", "a1a1"]]
    .map(([id, parent_id], priority) => ({ id, parent_id, priority, name: id[0].toUpperCase() + id.slice(1), completed: id === "done" })),
};
const exports_ = {}, seen = [];
const fake = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const send = (code, o) => res.writeHead(code).end(JSON.stringify(o));
  const key = req.headers.authorization?.replace("Bearer ", "");
  if (!outlines[key]) return send(401, { error: "invalid_credentials" });
  if (req.url === "/nodes-export") {
    exports_[key] = (exports_[key] ?? 0) + 1;
    return exports_[key] > 1 ? send(429, { error: "rate limited" }) : send(200, { nodes: outlines[key] });
  }
  if (req.url.startsWith("/nodes?")) return send(200, { nodes: outlines[key].filter((n) => n.parent_id === "p1") });
  seen.push(`${req.method} ${req.url}`);
  send(200, { status: "ok" });
});

const PORT = 18080, URL_ = `http://127.0.0.1:${PORT}`;
let server, logs = "";
before(async () => {
  fake.listen(0, "127.0.0.1");
  await once(fake, "listening");
  server = spawn("node", ["server.js"], {
    env: { ...process.env, PORT, COMMIT: "abc123", WORKFLOWY_API_URL: `http://127.0.0.1:${fake.address().port}` },
  });
  server.stdout.on("data", (d) => (logs += d));
  server.stderr.on("data", (d) => (logs += d));
  await once(server.stdout, "data");
});
after(() => { server.kill(); fake.close(); });

async function connect(key, path = "/mcp") {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_ + path),
    { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: Boolean(r.isError), text: r.content[0].text };
  };
  call.tools = (await client.listTools()).tools.map((t) => t.name);
  return call;
}
const post = (path, headers = {}, body) => fetch(URL_ + path, { method: "POST", headers, body });

test("each tool calls the right endpoint", async () => {
  const call = await connect(ALICE, "/mcp/allow-delete");
  const id = "https://workflowy.com/#/c1";
  for (const [tool, args, want] of [
    ["list_targets", {}, "GET /targets"],
    ["get_node", { id }, "GET /nodes/c1"],
    ["create_node", { parent_id: "today", name: "x" }, "POST /nodes"],
    ["update_node", { id, name: "x" }, "POST /nodes/c1"],
    ["move_node", { id, parent_id: "None" }, "POST /nodes/c1/move"],
    ["complete_node", { id }, "POST /nodes/c1/complete"],
    ["uncomplete_node", { id }, "POST /nodes/c1/uncomplete"],
    ["delete_node", { id }, "DELETE /nodes/c1"],
    ["create_mirror", { id, parent_id: "p1" }, "POST /nodes/c1/mirror"],
    ["remove_mirror", { id }, "DELETE /nodes/c1/mirror"],
  ]) {
    assert.equal((await call(tool, args)).error, false, tool);
    assert.equal(seen.at(-1), want);
  }
  const list = async (args) => JSON.parse((await call("list_children", { parent_id: "p1", ...args })).text);
  const active = await list({}), all = await list({ include_completed: true });
  assert.deepEqual(active.nodes.map((n) => n.id), ["c1"]);
  assert.equal(active.completed_hidden, 1);
  assert.deepEqual(all.nodes.map((n) => n.id), ["c2", "c1"]);
});

test("deleting needs the opt-in URL", async () => {
  const normal = await connect(ALICE), optedIn = await connect(ALICE, "/mcp/allow-delete");
  assert.deepEqual(optedIn.tools.filter((t) => !normal.tools.includes(t)), ["delete_node"]);
  const before = seen.length;
  const refused = await normal("delete_node", { id: "c1" }).catch(() => ({ error: true }));
  assert.equal(refused.error, true);
  assert.equal(seen.length, before); // nothing was sent to Workflowy
  assert.equal((await post("/mcp/allow-delete")).status, 401);
});

test("the read-only URL offers no way to change anything", async () => {
  const call = await connect(ALICE, "/mcp/read-only");
  assert.deepEqual(call.tools.toSorted(), ["get_node", "get_tree", "list_children", "list_targets", "search_nodes"]);
  const before = seen.length;
  for (const name of ["create_node", "update_node", "move_node", "complete_node", "delete_node", "remove_mirror"]) {
    const refused = await call(name, { id: "c1", parent_id: "p1", name: "x" }).catch(() => ({ error: true }));
    assert.equal(refused.error, true, name);
  }
  assert.equal(seen.length, before);
  assert.equal((await post("/mcp/read-only")).status, 401);
});

test("search and tree share one export, and keys never share data", async () => {
  const alice = await connect(ALICE), bob = await connect(BOB), bad = await connect(BAD);
  const [found, tree] = await Promise.all([alice("search_nodes", { query: "report" }), alice("get_tree", { id: "None", include_completed: true })]);
  assert.equal(JSON.parse(found.text).total, 1);
  assert.match(tree.text, /Work[\s\S]*Old report[\s\S]*Ship report/);
  assert.equal(exports_[ALICE], 1);
  assert.equal(JSON.parse((await bob("search_nodes", { query: "report" })).text).total, 0);
  assert.equal((await bad("search_nodes", { query: "report" })).error, true);
});

test("get_tree goes level by level and says what it left out", async () => {
  const call = await connect(CAROL);
  const tree = async (args) => (await call("get_tree", args)).text.split("\n");
  assert.deepEqual(await tree({ id: "None" }), ["Data age: 0s. 1 completed left out",
    "- A (a)", "  - A1 (a1)", "    - A1a (a1a) +1", "  - A2 (a2)", "- B (b)", "  - B1 (b1)"]);
  // A small limit still shows every top-level node before going deeper.
  assert.deepEqual((await tree({ id: "None", max_nodes: 3 })).slice(1), ["- A (a) +1", "  - A1 (a1) +1", "- B (b) +1"]);
  assert.match((await tree({ id: "None", max_nodes: 1 }))[0], /Stopped at max_nodes \(1\)\. \+1 more at the top level/);
  assert.deepEqual((await tree({ id: "a", max_depth: 1 })).slice(1), ["- A (a)", "  - A1 (a1) +1", "  - A2 (a2)"]);
  assert.deepEqual((await tree({ id: "done" })).slice(1), ["- [x] Done (done)"]); // asked for by ID
});

test("bad requests are refused", async () => {
  const auth = { Authorization: `Bearer ${ALICE}` };
  assert.equal((await post("/mcp")).status, 401);
  assert.equal((await post(`/mcp/${ALICE}`)).status, 404);
  assert.equal((await post(`/mcp?key=${ALICE}`)).status, 401);
  assert.equal((await post("/mcp", auth, "not json")).status, 400);
  assert.equal((await post("/mcp", auth, "x".repeat(1_100_000))).status, 413);
  assert.deepEqual(await (await fetch(`${URL_}/health`)).json(), { ok: true, commit: "abc123" });
});

test("the web pages render, and their links work", async () => {
  const get = async (path) => {
    const res = await fetch(URL_ + path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^text\/html/);
    return res.text();
  };
  const pages = { "/": await get("/"), "/privacy": await get("/privacy") };
  assert.match(pages["/privacy"], /<h1 id="privacy-policy">/);
  for (const [path, html] of Object.entries(pages)) {
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      if (href.startsWith("https://")) continue;
      const url = new URL(href, `http://x${path}`);
      assert.ok(pages[url.pathname], `${path} links to ${href}`);
      if (url.hash) assert.ok(pages[url.pathname].includes(`id="${url.hash.slice(1)}"`), `${path} links to ${href}`);
    }
  }
  assert.equal((await post("/")).status, 405);
});

test("keys and notes never reach the logs", () => {
  assert.equal(logs, `listening on ${PORT}\n`);
});
