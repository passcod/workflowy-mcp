# workflowy-mcp

A small remote MCP server that lets Claude (web and mobile) use the Workflowy API.
One file, no database, no accounts. This is a hobby project, not affiliated with Workflowy or Anthropic.

You give your Workflowy API key to Claude's connector. Claude sends it with each request, and
this server passes it on to Workflowy.

## Connect Claude

1. Read the warning below, and decide whether to use the public server or [host your own](#host-your-own).
2. Get a key from https://workflowy.com/api-key
3. Open https://claude.ai/customize/connectors and add a custom connector.
4. URL: `https://passcod-workflowy-mcp.fly.dev/mcp`
5. Sign-in method: **API key**, sent as `Authorization: Bearer`. Paste your Workflowy key.

## ⚠️ Using the public server means trusting me

**The public server sees your Workflowy API key and everything Claude reads or writes with it.**
That key gives full access to your outline: reading, editing and deleting.

The code here doesn't store or log keys or content. You can read it: it's all in
[`server.js`](server.js). GitHub Actions deploys it from this repository, and
[`/health`](https://passcod-workflowy-mcp.fly.dev/health) reports the commit it was built from.

**But you can't verify any of that from the outside.** I control the server, so I could run
different code and collect keys, and so could anyone who broke into my accounts. I don't and
won't, but you only have my word for it. If that's not good enough, and it's perfectly
reasonable if it isn't, host your own. It takes a few minutes.

If you change your mind later, revoke the key in Workflowy.

The public server comes with no guarantees, and may be slow, broken or gone at any time.

### What happens to your data

- Your key is held in memory only while a request is handled.
- `search_nodes` and `get_tree` fetch your whole outline and keep it in memory for about a
  minute, because Workflowy allows only one export per minute. It's filed under a hash of your
  key, so other users can't reach it.
- Nothing is written to disk. The application logs only that it started, and the error type
  if a request crashes. A [test](test.js) checks that keys and notes don't reach the logs.
- Traffic passes through [Fly.io](https://fly.io), which hosts the server.

## Host your own

With a [Fly.io](https://fly.io) account and `flyctl` installed:

```sh
git clone https://github.com/passcod/workflowy-mcp.git
cd workflowy-mcp
fly apps create YOUR-APP
fly deploy -a YOUR-APP --ha=false
```

Then connect Claude as above, using `https://YOUR-APP.fly.dev/mcp`. There are no secrets to set.

Any host that runs a Dockerfile and provides HTTPS works too, such as Railway. The server
listens on `PORT`, or 8080 by default.

## Tools

Direct API calls: `list_targets`, `get_node`, `list_children`, `create_node`, `update_node`,
`move_node`, `complete_node`, `uncomplete_node`, `delete_node`, `create_mirror`, `remove_mirror`

Built on the export endpoint, so results can lag by about a minute: `search_nodes`, `get_tree`

`delete_node` is permanent. Consider setting it to "needs approval" in Claude.

## Development

`npm ci && npm test` runs the server against a fake Workflowy API. Pushes to `main` are tested
and then deployed to the public server, using a `FLY_API_TOKEN` repository secret.
