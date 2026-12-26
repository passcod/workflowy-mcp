# workflowy-mcp

A small remote MCP server that lets Claude (web and mobile) use the Workflowy API.
One file, no database. Your Workflowy key stays in your host's secrets.

## Deploy to Fly

Get a key from https://workflowy.com/api-key, then run this in this folder:

```sh
fly launch --copy-config --no-deploy
export MCP_TOKEN=$(openssl rand -hex 32); echo "$MCP_TOKEN"   # save this
fly secrets set MCP_TOKEN="$MCP_TOKEN" WORKFLOWY_API_KEY="your-key"
fly deploy --ha=false
```

Check it: `https://YOUR-APP.fly.dev/health` should show `{"ok":true}`.

Railway also works: deploy the repo (it uses the Dockerfile) and set the same two variables.

## Connect Claude

1. Open https://claude.ai/customize/connectors and add a custom connector.
2. URL: `https://YOUR-APP.fly.dev/mcp`
3. Sign-in method: **API key**, sent as `Authorization: Bearer`. Paste `MCP_TOKEN`, not the Workflowy key.

If you don't see an API key option, choose **No sign-in** and use
`https://YOUR-APP.fly.dev/mcp/YOUR_MCP_TOKEN` as the URL. Treat that URL as a password.

## Tools

Direct API calls: `list_targets`, `get_node`, `list_children`, `create_node`, `update_node`,
`move_node`, `complete_node`, `uncomplete_node`, `delete_node`, `create_mirror`, `remove_mirror`

Built on the export endpoint: `search_nodes`, `get_tree`. Workflowy allows one export per
minute, so the last one is kept in memory and results can lag by about a minute.

## Good to know

- Anyone with `MCP_TOKEN` can read, change and delete your whole outline. To rotate it, run
  `fly secrets set MCP_TOKEN=...` and update the connector.
- `delete_node` is permanent. Set it to "needs approval" in Claude, or remove that tool from `server.js`.
