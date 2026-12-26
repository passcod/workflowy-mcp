# Privacy policy

Last updated: 27 December 2026

This covers the public server at `https://workflowy.passcod.nz`, run by
[@passcod](https://github.com/passcod) as a hobby project. If you host your own copy, or use
someone else's, this policy doesn't apply to it.

## What we handle, and why

The service connects AI apps to Workflowy, so it has to handle:

- **your Workflowy API key**, to make requests to Workflowy for you
- **your Workflowy content**, meaning whatever your AI app reads or writes through the service.
  Searching, or reading a whole branch, fetches your entire outline.

We use this data only to answer the requests you make through your AI app. We don't use it for
analytics, advertising, training AI models, or any other purpose, and we don't look at it.

## What we keep, and for how long

- **Your key** is held in memory only while a request is being handled.
- **Your outline** is cached in memory for about a minute after a search or branch read, because
  Workflowy limits how often it can be fetched. It's filed under a hash of your key, so other
  users can't reach it.
- **Logs** from our application contain no keys, content, or information about you.

We don't write any of your data to disk, and we have no database, accounts, cookies, or tracking.

## Who else is involved

- **[Fly.io](https://fly.io/legal/privacy-policy/)** hosts the server, so your data passes through
  their systems and those of
  [their own providers](https://fly.io/legal/sub-processors/). They may keep technical records of
  connections, such as IP addresses and times.
- **[Workflowy](https://workflowy.com/privacy-policy/)** receives your key and requests, as it would from any app using its API.
- **Your AI app** (such as Claude) stores your key and receives the results. That is covered by
  your agreement with its provider.

We don't sell, rent, or share your data with anyone else, unless the law requires us to.

The server runs in Virginia, in the United States. We chose that because, as of December 2026,
it's also where [Workflowy says it stores data](https://workflowy.com/privacy-policy/).

## Your choices

- To stop using the service, remove it from your AI app and revoke the key in Workflowy.
  Any cached copy is gone within about a minute, so there's nothing left for us to delete.
- If you'd rather not trust us with your data, [host your own](README.md#host-your-own).

## Changes and questions

Changes to this policy appear in this file's history. For questions,
[open an issue](https://github.com/passcod/workflowy-mcp/issues). Issues are public, so never
include your key or private content.
