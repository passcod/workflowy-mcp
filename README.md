# workflowy-mcp

A small remote MCP server for the Workflowy API. It works with any AI app that supports remote
MCP servers over Streamable HTTP and can send an API key, on the web, desktop or mobile.

One file, no database, no accounts. This is a hobby project, not affiliated with Workflowy.

You give your Workflowy API key to your AI app. The app sends it with each request, and this
server passes it on to Workflowy.

## Connect

Read the warning below first, and decide whether to use the public server or
[host your own](#host-your-own). Then get a key from https://workflowy.com/api-key and set up your app:

| Setting | Value |
| --- | --- |
| URL | `https://passcod-workflowy-mcp.fly.dev/mcp` |
| Transport | Streamable HTTP |
| Authentication | `Authorization: Bearer YOUR_WORKFLOWY_API_KEY` |

Apps that only support OAuth sign-in won't work.

### Choosing what your app can do

The URL sets which tools your app is offered:

| URL ending | Read | Create, edit, move, complete, mirror | Delete nodes |
| --- | --- | --- | --- |
| `/mcp/read-only` | Yes | No | No |
| `/mcp` (default) | Yes | Yes | No |
| `/mcp/allow-delete` | Yes | Yes | Yes |

Deletes are permanent, so if your app can ask for approval before using a tool, turn that on
for `delete_node`.

The server enforces this, but your Workflowy key itself always has full access, whichever URL
you use.

### Claude (web and mobile)

1. Open https://claude.ai/customize/connectors and add a custom connector.
2. Enter the URL above.
3. For the sign-in method, choose **API key**, sent as `Authorization: Bearer`, and paste your Workflowy key.

Once added, the connector also works in the mobile app.

## ⚠️ Using the public server means trusting me

**The public server sees your Workflowy API key and everything your AI app reads or writes with it.**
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

See the [privacy policy](PRIVACY.md) for what happens to your data. In short: it's used only to
answer your requests, your outline is cached in memory for about a minute, nothing is written to
disk, and it all passes through [Fly.io](https://fly.io), which hosts the server.

## Host your own

With a [Fly.io](https://fly.io) account and `flyctl` installed:

```sh
git clone https://github.com/passcod/workflowy-mcp.git
cd workflowy-mcp
fly apps create YOUR-APP
fly deploy -a YOUR-APP --ha=false
```

Then connect as above, using `https://YOUR-APP.fly.dev/mcp`. There are no secrets to set.

Any host that runs a Dockerfile and provides HTTPS works too, such as Railway. The server
listens on `PORT`, or 8080 by default.

## Tools

- **Read:** `list_targets`, `get_node`, `list_children`, `search_nodes`, `get_tree`
- **Write:** `create_node`, `update_node`, `move_node`, `complete_node`, `uncomplete_node`,
  `create_mirror`, `remove_mirror`
- **Delete:** `delete_node`

Most are direct API calls. `search_nodes` and `get_tree` are built on the export endpoint, so
their results can lag by about a minute.

## Development

`npm ci && npm test` runs the server against a fake Workflowy API. Pushes to `main` are tested
and then deployed to the public server, using a `FLY_API_TOKEN` secret in the
`production` environment.

## Licence

Public domain, under [CC0 1.0](LICENSE). Do what you like with it. Dependencies have their own licences.
