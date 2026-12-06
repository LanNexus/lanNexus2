# lanNexus2

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run 
```

This project was created using `bun init` in bun v1.3.10. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

## Historical repository imports

Admin `POST /api/v1/repos/:id/games/:gameId/import-jobs` and the corresponding
`servers/:serverId/import-jobs` accept an optional `selectedRevision` object:

```json
{ "selectedRevision": { "generation": "<uuid-v4>", "revision": 1, "sha256": "<lowercase-sha256>", "size": 1234 } }
```

The server checks current generation and the exact revision metadata using at
most two bounded history requests, then checks the immutable manifest, streamed
archive digest and size, and embedded manifest. A selection never falls back to
the latest or legacy endpoint. Repeated starts for the same selection share a
running job; a different selection or an ordinary latest import for the same
item returns 409 while it runs. The job includes `selectedRevision` for status
and progress. Omitting it preserves latest imports, including legacy fallback;
the synchronous import endpoints continue to import latest only.

The admin compatibility endpoints accept the same four fields as query
parameters to check the selected revision's manifest. Warnings are advisory;
the subsequent job independently revalidates the selection.

## Game repository upgrades

Admins can call `GET /api/v1/games/:id/repository-upgrade` to obtain the
tracked revision, latest revision and an opaque `localToken`. To upgrade, send
`POST /api/v1/games/:id/repository-upgrade` with JSON:

```json
{ "generation": "<generation>", "revision": 2, "digest": "<sha256>", "localToken": "<token>" }
```

The target is the exact immutable revision, which may be older than the latest
but must be newer than the tracked revision in the same generation. Both the
current provenance and target are checked against repository history. The
server verifies streamed ZIP bytes and the complete embedded manifest, then
rechecks the remote history and the local game, attachment links, and repository
URL before committing. A conflict requires a fresh status check. Legacy
untracked games and repositories without revision history cannot be upgraded.

The upgrade replaces game metadata, scripts and artwork with the selected
revision, but keeps the local ID, source identity, publication status, creation
time and existing relationships. Existing library attachments remain linked;
the selected revision's attachments are added. Linked servers retain runtime
state; inherited names, GameDig types and query ports follow the game subject to
port-conflict checks. No installation, restart or deployment is triggered.
Upgrade WebSocket notifications are admin-only; other clients must refresh.

The local token represents the saved game and attachment links, not unsaved
browser forms. There is no distributed transaction with the remote repository:
it can change after the final remote check. The upgrade remains pinned to the
verified bytes and does not follow a newer revision. Transfers use the existing
import limits, cancellation and admission controls. A process crash can leave
temporary files, as with ordinary imports.
