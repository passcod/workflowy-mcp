# workflowy-mcp

A small remote MCP server that lets Claude (web and mobile) use the Workflowy API.
One file, no database, nothing to configure on the server.

You give your Workflowy API key to Claude's connector. Claude sends it with each request, and
this server passes it on to Workflowy. The key is never stored or logged here.

## Deploy to Fly

```sh
fly launch --copy-config --no-deploy
fly deploy --ha=false
```

Check it: `https://YOUR-APP.fly.dev/health` should show `{"ok":true}`.

Railway also works: deploy the repo (it uses the Dockerfile) and generate a public domain.

## Connect Claude

1. Get a key from https://workflowy.com/api-key
2. Open https://claude.ai/customize/connectors and add a custom connector.
3. URL: `https://YOUR-APP.fly.dev/mcp`
4. Sign-in method: **API key**, sent as `Authorization: Bearer`. Paste your Workflowy key.

## Tools

Direct API calls: `list_targets`, `get_node`, `list_children`, `create_node`, `update_node`,
`move_node`, `complete_node`, `uncomplete_node`, `delete_node`, `create_mirror`, `remove_mirror`

Built on the export endpoint: `search_nodes`, `get_tree`. Workflowy allows one export per
minute, so the last one is kept in memory and results can lag by about a minute.

## Good to know

- Anyone who finds the server's URL can use it, but only with a Workflowy key of their own.
  It gives no access to your outline.
- Up to five recent outlines are held in memory for search, separated by key. They are never
  written to disk, and are gone when the machine stops.
- To cut off access, revoke the key in Workflowy.
- `delete_node` is permanent. Set it to "needs approval" in Claude, or remove that tool from `server.js`.
