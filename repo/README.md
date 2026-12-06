# lanNexus2 Repo

A standalone Bun + Hono + SQLite service that ingests lanNexus2 game-export
and game-server export archives, indexes their manifest metadata, serves a
REST API for browsing and downloading them, and provides a minimal plain-HTML
admin surface for renaming games and replacing icons.

## Requirements

- Bun 1.x (uses the built-in `bun:sqlite` driver)

## Quick start

```bash
bun install
cp .env.example .env
bun run dev
```

The server listens on `http://localhost:4000` by default.

Archives already on disk are not indexed automatically. With the server
stopped, run `bun run scan --no-prune` to explicitly import them.

## Optional Docker setup (repo only)

Requires Docker Engine and Docker Compose v2; Bun is included in the image.
This starts only the repository service (JSON API and admin UI), not the main
app, web client, or agent.
Run from `repo/`:

```bash
cp .env.example .env
# Edit .env before starting (see below).
docker compose up -d --build
```

Set a strong, random `REPO_AUTH_TOKEN` in `.env`. **A blank token means public
writes and an open admin UI**; reads are always public. When set, the JSON write
endpoints require a bearer token and the admin pages require HTTP Basic auth
with the same token. Set `REPO_PUBLIC_URL` explicitly to the externally
reachable repo URL, including the published port or reverse-proxy HTTPS
address. For local-only use, set
`REPO_PUBLIC_URL=http://localhost:4000`. Do not use a container hostname or
`localhost` when remote consumers need to follow image/download URLs.

Compose publishes `127.0.0.1:4000` by default. `PORT` in `.env` changes the
**host** port; the container always listens on `4000`. To opt into trusted-LAN
access, for example, set:

```dotenv
REPO_BIND_IP=0.0.0.0
PORT=4000
REPO_PUBLIC_URL=http://192.168.1.10:4000
```

Replace the example IP with your host's reachable address, restrict access with
the host firewall, and rerun `docker compose up -d` after configuration changes.
Use a TLS reverse proxy beyond a trusted LAN; bearer tokens and Basic
credentials do not encrypt HTTP traffic. For large archives, provision disk
headroom on the Docker volume's backing filesystem and configure proxy body
limits, buffering, and timeouts; see
[Large-transfer deployment](#large-transfer-deployment).

### Container storage and recovery

- The named `repo-storage` volume (normally prefixed by the Compose project
  name) persists at `/storage` across container rebuilds and recreation.
  Compose overrides `.env` storage settings with `/storage/data/repo.db`,
  `/storage/zips`, `/storage/server-zips`, `/storage/images`, and `/storage/tmp`;
  it also fixes `TMPDIR` to `/storage/tmp` and `NODE_ENV` to `production`.
- The container runs as non-root `bun` (UID/GID `1000:1000`) with a read-only
  root filesystem; `/storage` remains writable. A new named volume is initialized
  with the image's ownership and private directory permissions. Existing volumes
  or replacement bind mounts must already allow UID 1000 to write all storage
  directories and files; the container does not repair ownership at startup.
- Existing native storage is **not imported automatically**, and local data and
  `.env` are excluded from the build context. To migrate or back up, stop every
  writer first and copy the complete storage layout (including SQLite companion
  files if present), preserving ownership and permissions. Back up the stopped
  volume before changes. `docker compose down` keeps it;
  **`docker compose down -v` destroys its data**.
- Use only one writer per storage volume, including CLI scans and native
  processes. The PID lock is not a cross-container coordination mechanism.
  After an unclean shutdown, `/storage/tmp/repo.lock` can survive and its PID
  can be reused in a new container, falsely reporting another running instance.
  Only after confirming **all writers using this storage are stopped**, remove
  that stale lock and restart:

  ```bash
  docker compose stop repo
  docker compose run --rm --no-deps --entrypoint /bin/rm repo -f /storage/tmp/repo.lock
  docker compose up -d
  ```

## Re-indexing while the server is stopped

The server holds an exclusive lockfile at `tmp/repo.lock` for its lifetime.
While it runs, `bun run scan` refuses to start and exits with an error instead
of racing uploads and pruning live data. To re-index:

```bash
# Stop the server (Ctrl+C in its terminal), then run the scan and start it again:
bun run scan
bun run dev
```

The scan must run in its own process, with the server stopped, so it can take
the lock.

## Revision storage in progress

Game and server uploads and scans retain verified ZIP snapshots in the hidden
`.revisions` directory under the corresponding ZIP directory. Existing items
are backfilled when they are scanned or uploaded; backfill fails if the old ZIP
does not match its catalog digest. Snapshots are separate copies, so provision
disk space for the current ZIP, retained snapshots, and temporary staging.

Before listening or running a CLI scan, the service holds its process lock and
restores each catalog item's latest committed revision from its retained ZIP,
verifying its SHA-256, size, manifest and bounded ZIP entries. Game images are
reconstructed from that ZIP; an administrator-uploaded icon is preserved from
the current image directory or a matching ingest backup. Catalog metadata is
not rewritten. Rows without revisions are left alone. Missing or corrupt latest
snapshots, unavailable or conflicting edited icons, and recovery errors stop
startup or the scan; restore the required files from a trusted backup before
retrying. Older revisions are not required. Recovery does not discover or
publish orphan files. Explicit scans still import on-disk ZIPs and can prune
legacy rows; review files before running them.

Ingest retains interrupted backups under `.bak-*`; recovery retains replaced
files under `.recovery-backup-*`. Interrupted work can also leave `.stage-*` or
`.recovery-*` files. There is no automatic cleanup. Inspect these
with all writers stopped and retain backups needed for edited icons before
removing anything. Startup requires enough disk for a staged ZIP and images and
may take time proportional to the latest snapshots. The lock only coordinates
writers using the same lock path and PID namespace; external changes are not
protected. The synchronous `createApp` factory does not acquire a lock or run
recovery; embedded callers must acquire the same exclusive lock and await
`recoverRevisions` before accepting requests. Recovery uses filesystem renames
but does not fsync files and directories, so it does not guarantee durability
across power loss or storage failure.

The public JSON API offers `GET /games/:id/versions` and
`GET /servers/:id/versions` (up to 100 newest first, with `nextBefore` for the
`before` query parameter). Each returned generation and revision identifies a
snapshot at `/:id/versions/:generation/:revision/manifest` and
`/:id/versions/:generation/:revision/download` under the appropriate resource.
Bearer-authenticated JSON writes can promote either kind with
`POST /games/:id/versions/:generation/:revision/promote` or the corresponding
`/servers` path and body `{ "expectedLatestRevision": 2 }`. The generation and
latest revision must still match or the request returns `409`. Promotion
validates the retained ZIP and publishes its unchanged bytes as a new revision,
even when it is already current; the response matches an upload (`201`). It
shares upload admission, cancellation, and disk staging requirements.

To publish a new ZIP to a specifically selected existing item, send multipart
field `file` to `POST /games/:id/versions` or `POST /servers/:id/versions` with
the write bearer token, `X-Repo-Generation` (the lowercase UUID returned by the
versions list), and `X-Repo-Expected-Revision` (a positive decimal revision).
The embedded manifest ID must match `:id`. A missing item returns `404`; a
changed generation or latest revision returns `409`, including after deletion
and recreation. Malformed headers or a mismatched manifest return `400`.
Matching current bytes return `200` without adding a revision; changed bytes
return `201`. Re-read the versions list before retrying a conflict. The endpoint
uses the same validation, limits, admission, cancellation, and staging as the
existing uploads, which remain unchanged and can still create or replace items.
The precondition and commit are coordinated by the existing process-local per-ID
lock; external writers that bypass the service lock are not coordinated.

The main application's revision browsing, historical imports, rollback, and
local upgrade support are not available yet. Snapshot files are shared by digest and are not removed
when items are deleted or an ingest fails; there is currently no garbage
collector. Do not remove them while the service is running, and do not rely on
this incomplete feature as a backup. Keep independent backups of the complete
repository storage.

## Configuration

All configuration comes from environment variables. Relative storage paths are
resolved against the app root (the directory containing `package.json`), not the
current working directory. The app refuses to start if a required variable is
missing or invalid.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4000` | HTTP port the server listens on. |
| `REPO_DB_PATH` | `./data/repo.db` | Path to the SQLite database file. Created automatically, including its parent directory. |
| `REPO_ZIPS_DIR` | `./zips` | Directory where ingested game archives are stored as `<game-id>.zip`. |
| `REPO_SERVER_ZIPS_DIR` | `./server-zips` | Directory where ingested game-server export archives are stored as `<server-id>.zip`. |
| `REPO_IMAGES_DIR` | `./images` | Directory where extracted game export images are stored as `<game-id>/<file>`. |
| `REPO_TMP_DIR` | `./tmp` | Scratch directory for uploads and staged ingest files. |
| `REPO_PUBLIC_URL` | `http://localhost:4000` | Public base URL used to build absolute image and download URLs in API responses. Must be a full http(s) URL; trailing slashes are stripped. When unset, derived from `APP_URL` on port 4000. Also the expected host for same-origin admin form submissions. |
| `REPO_CORS_ORIGIN` | _(unset)_ | When set, enables CORS for exactly this origin. When empty, CORS is disabled. |
| `REPO_AUTH_TOKEN` | _(unset)_ | When set, JSON writes (including game and server version promotion) require `Authorization: Bearer <token>`, and the admin UI (`/`, `/games/:id/edit`, `POST /games/:id`) requires HTTP Basic auth with the same token. JSON API reads stay public. When empty, both the JSON writes and the admin surface are open. |
| `REPO_MAX_UPLOAD_BYTES` | `68719476736` | Maximum uploaded outer export ZIP size (64 GiB); enforced while streaming to temporary storage. The listener allows an additional 1 MiB for multipart framing. |
| `REPO_ZIP_MAX_ENTRY_BYTES` | `536870912` | Maximum decompressed size of a selected outer ZIP entry, including each library attachment/image (512 MiB); manifests have a separate 1,000,000-byte cap. |
| `REPO_ZIP_MAX_TOTAL_BYTES` | `2147483648` | Maximum combined decompressed size across selected metadata, images, and library attachments in a single pass (2 GiB). Library ZIP contents are not recursively extracted; nested installation archives are not decompressed. |
| `REPO_ZIP_MAX_ENTRIES` | `1000` | Maximum central-directory records, including skipped entries and directories. |
| `REPO_TRANSFER_TIMEOUT_MS` | `21600000` | Upload and ingestion deadline (6 hours). Streamed responses use a 255-second idle timeout rather than this total deadline. |
| `LOG_LEVEL` | `info` | Log level: `debug`, `info`, `warn`, or `error`. |
| `NODE_ENV` | `development` | Runtime mode: `development`, `test`, or `production`. In production, unexpected errors return a generic message and omit stack traces from logs. |

See `.env.example` for a ready-to-edit template.

## Large-transfer deployment

The repository stores outer game/server export ZIPs, which contain a nested
installation archive plus metadata and, where applicable, images, configs, and
linked library ZIPs.
Allow headroom above the installation archive's size for this outer export.
The main app defaults to 50 GiB raw installation archives and 64 GiB outer
exports. Its exports use ZIP64 even for small files; consumers must support it.
The repo inspects ZIP64 metadata and extracts selected images without loading
the entire export or inflating the nested installation archive into memory.

The limits belong to different services:

| Service / environment | Variable | Default |
|---|---|---|
| Main app (`server/.env`) | `ARCHIVE_UPLOAD_MAX_BYTES` | `53687091200` (50 GiB raw game/server archive) |
| Main app (`server/.env`) | `SERVER_IMPORT_MAX_BYTES` | `68719476736` (64 GiB server export ZIP import) |
| Main app (`server/.env`) | `REPO_UPLOAD_MAX_BYTES` / `REPO_IMPORT_MAX_BYTES` | `68719476736` (64 GiB outer export ZIP) |
| Main app (`server/.env`) | `HTTP_TRANSFER_TIMEOUT_MS` / `REPO_UPLOAD_TIMEOUT_MS` / `REPO_IMPORT_TIMEOUT_MS` | `21600000` (6 hours) |
| Standalone repo (`repo/.env`) | `REPO_MAX_UPLOAD_BYTES` / `REPO_TRANSFER_TIMEOUT_MS` | `68719476736` / `21600000` |
| Standalone repo (`repo/.env`) | `REPO_ZIP_MAX_ENTRY_BYTES` | `536870912` (512 MiB per selected attachment/image) |
| Standalone repo (`repo/.env`) | `REPO_ZIP_MAX_TOTAL_BYTES` | `2147483648` (2 GiB combined selected metadata/images/library attachments) |

**A 64 GiB outer ZIP allowance does not permit a 64 GiB library attachment.**
The selected-entry limits above also apply: an opaque nested library ZIP counts
as decompressed outer-entry content, without recursively extracting its contents.
Larger attachments require explicitly raising the existing `REPO_ZIP_MAX_ENTRY_BYTES`
and, when needed, `REPO_ZIP_MAX_TOTAL_BYTES` in `repo/.env`. There are no automatic
overrides or new environment variables. Main-app limits (64 GiB defaults), proxy
limits, disk space, and deadlines must also permit the transfer. Exceeding any
limit fails the whole operation; attachments are never omitted or truncated to fit.

The main app streams exports to browser downloads directly, without an in-memory
browser Blob. Uploading to a registered repo first writes a temporary export on
the main app host, then streams that file to the repo. Main-app server imports
stream extracted files to disk rather than buffering whole archives.

Linked library ZIPs consume the existing outer/export and aggregate import
budgets; they are not raw installation archives governed by the main app's
separate 50 GiB archive cap. Uncapped main-app library uploads can therefore be
too large to export: export fails rather than dropping or truncating attachments.
No new transfer setting is required, and existing admission, deadlines, and disk
requirements remain in effect. Allow space for independent library copies on
each main-app import, even when several exports contain the same source file.

- Provision free space on both the main app and repo hosts for several archive
  copies: source files, temporary exports/uploads, staged replacements, and
  extracted local copies can coexist. Also budget space for reverse-proxy
  request buffering if enabled. Main-app transfer admission is limited to two
  concurrent transfers per process. Free-space checks are snapshots, not space
  reservations; neither these checks nor concurrency limits are disk quotas.
  Normal completion/failure removes temporary exports, but there is no crash
  janitor. Inspect leftover staging files after a crash before deleting them.
- Configure reverse-proxy request-body limits and upload/read/send timeouts on
  both services for the intended transfer size and duration. A proxy can reject
  or time out a request before the application's limits are reached.
- Uploads are not resumable; an interrupted upload must restart. Stored repo
  downloads support byte ranges as documented below.
- Archive transfer limits do not raise metadata, image, or config-editor caps.
  Agent installation is separate and retains its 15 GiB archive limit; storing
  or transferring a larger archive does not make it installable by an agent.

Verification includes an actual 4 GiB + 17-byte stream and a 100 MiB stream.
Sparse 50 GiB fixtures verify ZIP64 metadata handling only, not a full transfer.
A full-size 50 GiB end-to-end transfer has not yet been verified. Validate free
space, proxy settings, and ZIP64 compatibility in your deployment before relying
on transfers at that size.

## Storage layout

```
zips/<game-id>.zip          ingested game archives
server-zips/<server-id>.zip ingested game-server export archives
images/<game-id>/<file>     images extracted from the game export archive
data/repo.db                SQLite database
```

`zips/`, `images/`, `server-zips/`, `data/`, and `tmp/` are gitignored, along with `.env`,
`node_modules/`, `dist/`, `*.log`, and `coverage/`.

## CLI

### Scan

```bash
bun run scan              # human-readable summary
bun run scan --json       # machine-readable JSON summary
bun run scan --no-prune   # index without deleting rows for missing zips
```

Runs the game and server scans concurrently: the game scan walks
`REPO_ZIPS_DIR` and the server scan walks `REPO_SERVER_ZIPS_DIR`. Each indexes
every valid archive, normalizes the filename to its manifest id, and prunes
database rows whose archive file is gone. Pass `--no-prune` to skip pruning.
Orphaned game image directories are removed too; server archives are stored
whole and never extracted, so there is no image cleanup. Files must match
`^[A-Za-z0-9_-]+\.zip$` to be considered.

The summary is `{ games: <summary>, servers: <summary> }`, where each summary
contains:

| Field | Meaning |
|---|---|
| `scanned` | Zip files found in the directory. |
| `ingested` | Newly indexed items (including re-ingests with changed content). |
| `skipped` | Items already present with the same content hash. |
| `pruned` | Database rows removed because their zip file disappeared. |
| `errors` | Files or rows that could not be processed. |

The command exits with code 1 when either scan reports errors. It cannot run
while the server is up: the server holds `tmp/repo.lock` for its lifetime, and
the scan exits if that lock is already held.

## API

JSON API reads are public. When `REPO_AUTH_TOKEN` is set, the write endpoints
(`POST /games`, `PATCH /games/:id`, `DELETE /games/:id`, `POST /servers`,
`PATCH /servers/:id`, `DELETE /servers/:id`, and both version promotion routes) require an
`Authorization: Bearer <token>` header; requests with a missing or invalid token
receive `401` with `{ "message": "Invalid or missing auth token", "code": "UNAUTHORIZED" }`.
The admin UI is separate: when a token is configured, its routes (`/`,
`/games/:id/edit`, `POST /games/:id`) require HTTP Basic auth against the same
token (see [Admin UI](#admin-ui)).

```bash
curl http://localhost:4000/games
```

### GET /health

Public. Liveness check.

**Response 200**

```json
{ "status": "ok", "timestamp": "2026-01-01T00:00:00.000Z" }
```

### GET /games

Lists games as summary objects.

Query parameters:

| Parameter | Type | Default | Description |
|---|---|---|---|
| `search` | string | — | Case-insensitive substring match against name and description. |
| `type` | string | — | Exact match on game type. |
| `status` | string | — | Exact match on status. |
| `page` | integer >= 1 | `1` | Page number. |
| `limit` / `perPage` | integer 1–100 | `20` | Items per page (aliases). Maximum 100. |

Results are ordered by name ascending, then updated time descending.

**Response 200**

```json
{
  "items": [
    {
      "id": "game-a",
      "name": "Alpha",
      "type": "fps",
      "status": "Published",
      "description": "First game",
      "needsKey": false,
      "icon": "http://localhost:4000/games/game-a/images/icon.png",
      "logo": null,
      "headerImage": null,
      "imageCard": null,
      "heroImage": null,
      "executable": null,
      "executables": [],
      "downloadUrl": "http://localhost:4000/games/game-a/download",
      "size": 123456,
      "sha256": "…",
      "updatedAt": "2026-01-01T00:00:00.000Z",
      "steamAppId": null,
      "rawgId": null,
      "steamGridDbId": null
    }
  ],
  "meta": { "page": 1, "perPage": 20, "total": 1, "totalPages": 1 }
}
```

### GET /games/:id

Returns the full game detail: the manifest exactly as
exported (extra fields preserved), with image fields rewritten to absolute URLs
served by this app and a server-computed `downloadUrl` / `size` / `sha256` added.
`downloadUrl` is the absolute URL of `GET /games/:id/download`.

**Response 200**

```json
{
  "id": "game-a",
  "name": "Alpha",
  "type": "fps",
  "status": "Published",
  "icon": "http://localhost:4000/games/game-a/images/icon.png",
  "downloadUrl": "http://localhost:4000/games/game-a/download",
  "size": 123456,
  "sha256": "…"
}
```

### GET /games/:id/manifest

Returns the raw `manifest.json` contents exactly as stored,
with `Content-Type: application/json; charset=utf-8`.

### GET /games/:id/download

Streams the stored zip archive.

Headers on every response:

- `Content-Type: application/zip`
- `Content-Disposition: attachment; filename="<sanitized-name>-<id>.zip"`
- `ETag: "<sha256>"`
- `Last-Modified`
- `Accept-Ranges: bytes`
- `Cache-Control: no-cache`
- `X-Content-Type-Options: nosniff`

Supports conditional and range requests:

- `If-None-Match` / `If-Modified-Since` matching returns `304 Not Modified`.
- A single valid `Range: bytes=...` header returns `206 Partial Content` with
  `Content-Range` and `Content-Length`.
- An unsatisfiable or malformed range returns `416` with `Content-Range: bytes */<size>`.
- Multi-range requests fall back to a full `200` response.

### GET /games/:id/images/:file

Serves an extracted image from `images/<id>/<file>`.

The id and filename are validated, and the resolved file must stay inside the
game's image directory. Responses include the correct `Content-Type`,
`Content-Length`, `Cache-Control: public, max-age=3600`, and
`X-Content-Type-Options: nosniff`.

### PATCH /games/:id

Requires the auth token when `REPO_AUTH_TOKEN` is configured.

This JSON endpoint renames a game only; it cannot replace the icon. To rename
and/or replace the icon from a browser, use the admin form's `POST /games/:id`
endpoint described in [Admin UI](#admin-ui), which is separate from this
endpoint and from the bearer-protected `POST /games` ingest endpoint.

Updates a game's display name from a JSON body. The name is trimmed, required,
and limited to 255 characters. The edit is written to both the `games.name`
column (used by list/search) and the stored manifest (used by the detail and
manifest endpoints), and advances `updated_at` and the manifest's `updatedAt`.
`created_at`, `ingested_at`, `sha256`, and `size` are left untouched.

Request: `application/json`

```json
{ "name": "New name" }
```

**Response 200** — the same flat game detail object returned by
`GET /games/:id`.

**Response 400** — `VALIDATION_ERROR`. A well-formed body whose name is
missing, blank, or longer than 255 characters includes a `details` field with
field-level information; malformed JSON returns `{ message, code }` without
`details`.

**Response 404** — unknown or invalid id.

```bash
curl -X PATCH http://localhost:4000/games/game-a \
  -H 'Content-Type: application/json' \
  -d '{"name":"New name"}'
```

### POST /games

Ingests a game export. Requires the auth token when `REPO_AUTH_TOKEN` is
configured.

Request: `multipart/form-data` with a single file in the field named `file`.
The body is streamed to a temporary file, so uploads are not buffered in
memory. Uploads are serialized per game id to avoid concurrent writes.

Responses:

- `201 Created` — new game or changed content (returns the game detail).
- `200 OK` — the same archive was already indexed (identical sha256).

```bash
curl -X POST http://localhost:4000/games \
  -F "file=@./my-game.zip"
```

### DELETE /games/:id

Requires the auth token when `REPO_AUTH_TOKEN` is configured.

Deletes the game's zip, extracted image directory, and database row.

**Response 204** with an empty body.

```bash
curl -X DELETE http://localhost:4000/games/game-a
```

### GET /servers

Lists game servers as summary objects.

Query parameters:

| Parameter | Type | Default | Description |
|---|---|---|---|
| `search` | string | — | Case-insensitive substring match against name and game name. |
| `gameId` | string | — | Exact match on the linked game id. |
| `page` | integer >= 1 | `1` | Page number. |
| `limit` / `perPage` | integer 1–100 | `20` | Items per page (aliases). Maximum 100. |

Results are ordered by name ascending, then updated time descending.

**Response 200**

```json
{
  "items": [
    {
      "id": "12",
      "name": "Alpha Server",
      "gameId": "game-a",
      "gameName": "Alpha",
      "gamedigType": "valve",
      "status": "stopped",
      "downloadUrl": "http://localhost:4000/servers/12/download",
      "size": 123456,
      "sha256": "…",
      "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "perPage": 20, "total": 1, "totalPages": 1 }
}
```

### GET /servers/:id

Returns the full server detail: the `game-server.json` manifest exactly as
exported (extra fields preserved), with a server-computed
`downloadUrl` / `size` / `sha256` added. Server manifests carry no image fields,
so nothing is rewritten. `downloadUrl` is the absolute URL of
`GET /servers/:id/download`.

The `:id` is a string. Exported manifests may carry a numeric `id`, which the
repo normalizes to a string on ingest.

**Response 200**

```json
{
  "id": "12",
  "name": "Alpha Server",
  "gameId": "game-a",
  "game_name": "Alpha",
  "gamedigType": "valve",
  "status": "stopped",
  "downloadUrl": "http://localhost:4000/servers/12/download",
  "size": 123456,
  "sha256": "…"
}
```

### GET /servers/:id/manifest

Returns the raw `game-server.json` contents exactly as stored,
with `Content-Type: application/json; charset=utf-8`.

### GET /servers/:id/download

Streams the stored export zip with the same headers, conditional requests, and
byte-range support as `GET /games/:id/download`.

### PATCH /servers/:id

Requires the auth token when `REPO_AUTH_TOKEN` is configured.

Renames a server from a JSON body. The name is trimmed, required, and limited
to 255 characters. The edit is written to both the `servers.name` column (used
by list/search) and the stored manifest (used by the detail and manifest
endpoints), and advances `updated_at` and the manifest's `updatedAt`.
`created_at`, `ingested_at`, `sha256`, and `size` are left untouched.

Request: `application/json`

```json
{ "name": "New name" }
```

**Response 200** — the same flat server detail object returned by
`GET /servers/:id`.

**Response 400** — `VALIDATION_ERROR` with a `details` field for a missing,
blank, or over-long name; malformed JSON returns `{ message, code }` without
`details`.

**Response 404** — unknown or invalid id.

```bash
curl -X PATCH http://localhost:4000/servers/12 \
  -H 'Content-Type: application/json' \
  -d '{"name":"New name"}'
```

### POST /servers

Ingests a game-server export. Requires the auth token when `REPO_AUTH_TOKEN` is
configured.

Request: `multipart/form-data` with a single file in the field named `file`.
The body is streamed to a temporary file, so uploads are not buffered in
memory. Uploads are serialized per server id to avoid concurrent writes.

Responses:

- `201 Created` — new server or changed content (returns the server detail).
- `200 OK` — the same archive was already indexed (identical sha256).

```bash
curl -X POST http://localhost:4000/servers \
  -F "file=@./my-server.zip"
```

### DELETE /servers/:id

Requires the auth token when `REPO_AUTH_TOKEN` is configured.

Deletes the server's zip and database row.

**Response 204** with an empty body.

```bash
curl -X DELETE http://localhost:4000/servers/12
```

## Admin UI

The service also serves a minimal plain-HTML admin surface at the root for
renaming games and replacing icons from a browser. It uses inline CSS only and
has no API client or build step. Admin HTML responses set
`Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and a restrictive
`Content-Security-Policy` (`default-src 'none'`; inline styles, image loads,
and same-origin form posts only).

When `REPO_AUTH_TOKEN` is configured, every admin route requires HTTP Basic
auth against that token. Browsers prompt once per origin and resend the
credentials for same-origin requests, including the form POST. Missing or wrong
credentials return `401` with
`WWW-Authenticate: Basic realm="lanNexus2 Repo admin"`. The token is never
rendered in HTML or error pages. When no token is configured, the admin surface
is open.

### GET /

HTML game list, bounded to 1000 rows. Each row shows the game name, type, and
status, with an `Edit` link to that game's edit page.

### GET /games/:id/edit

HTML edit form for one game: current name, current icon preview (when the game
has one), a `name` text field, and an `icon` file field. Unknown or invalid ids
return an HTML `404`.

### POST /games/:id

Handles the edit form. The request is `multipart/form-data` and is distinct from
the bearer-protected `POST /games` ingest endpoint.

| Field | Required | Rules |
|---|---|---|
| `name` | One of `name` or `icon` must be supplied | Trimmed; 1-255 characters once present. |
| `icon` | One of `name` or `icon` must be supplied | PNG, JPG, WebP, or GIF; 5 MB max; magic bytes sniffed. Stored as `images/<id>/icon-<uuid>.<ext>`. |

The client-supplied filename and MIME type are ignored; the stored filename and
extension come from the sniffed content. The icon is referenced as
`images/<filename>` in the database and manifest. A previous server-stored icon
is removed when no manifest value still references it.

The form is parsed with `@fastify/busboy` 3.2.6. Limits: 1 file, 2 fields,
10 parts, 5 MB per file, and a whole-body ceiling of 5 MB + 16 KB. Oversized,
malformed, or extra-part bodies are rejected, and any staged temporary files
are removed.

Responses:

- `303 See Other` on success, redirecting to `/games/<id>/edit?saved=1`; the
  edit page then shows a "Changes saved." notice.
- `400` re-renders the form with an inline error when validation fails.
- `404` HTML when the id is unknown or invalid.
- `401` with a `WWW-Authenticate: Basic realm="lanNexus2 Repo admin"` challenge
  when Basic credentials are missing or wrong.

Submissions are subject to the same-origin rule in
[Security notes](#security-notes): when an `Origin` header is present, the
`Host` header must be present and match it, and the host must be the configured
`REPO_PUBLIC_URL` host or a loopback/private/link-local/`.local` address.
Otherwise the request is rejected with `403`. Non-browser clients that send no
`Origin` header are unaffected.

## Response format

JSON API responses are flat objects. There is no `success` boolean and no
`data` wrapper. Admin UI responses are HTML pages, as described above.

Errors use a flat `{ message, code }` shape. Validation failures add a
`details` field with field-level information.

| Code | Status | Meaning |
|---|---|---|
| `BAD_REQUEST` | 400 | Generic bad request. |
| `VALIDATION_ERROR` | 400 | Request or manifest failed validation (`details` included). |
| `NOT_FOUND` | 404 | Resource does not exist. |
| `CONFLICT` | 409 | Duplicate or conflicting resource. |
| `INTERNAL_ERROR` | 500 | Unexpected server error. |

Example error:

```json
{ "message": "Game not found", "code": "NOT_FOUND" }
```

## Ingest rules

An archive is accepted only when all of the following hold:

- The file is a valid ZIP archive (verified by magic bytes).
- It contains `manifest.json` at the archive root.
- The manifest parses as JSON and includes valid `id`, `name`, and `type`
  fields. The id must match `^[A-Za-z0-9_-]{1,64}$`.
- Additional manifest fields are preserved verbatim; `libraryFiles`, when
  present, must satisfy the [linked-library-file contract](#linked-library-files).
- `manifest.json` is limited to 1,000,000 bytes independently of archive limits.

During ingest:

- The archive's sha256 and byte size are recorded.
- Entries under `images/` with safe single-segment names and image extensions
  (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`) are extracted to
  `images/<game-id>/`.
- Re-uploading an identical archive (same sha256) is a no-op that returns
  `200 OK`.
- On scan, the zip filename is normalized to `<manifest-id>.zip`, so a
  misnamed import does not create a duplicate entry.

Uploads are staged in `REPO_TMP_DIR` and swapped into place atomically; a failed
ingest rolls back the previous zip (and images for games).

### Game-server exports

Server exports are validated and stored differently from games:

- The archive must contain `game-server.json` at the root.
- The manifest `id` may be a number or a string; numbers are normalized to
  strings to match the text primary key. After normalization the id must match
  `^[A-Za-z0-9_-]{1,64}$`.
- `game-server.json` is limited to 1 MB so a malicious archive cannot force a
  large allocation before parsing.
- Only identity fields (`name`, `gameId`, `game_name`, `gamedigType`,
  `status`, `archive_filename`, `configs`) and the optional `libraryFiles`
  extension are strictly validated; everything else is preserved verbatim.
- The whole zip is stored under `server-zips/<server-id>.zip`. Nothing is
  extracted, so there is no image directory and no orphan cleanup.
- Re-uploading an identical archive (same sha256) is a no-op that returns
  `200 OK`.

### Linked library files

Game `manifest.json` and server `game-server.json` may include this extension:

```json
{
  "libraryFiles": {
    "version": 1,
    "items": [{
      "path": "library-files/12345678-1234-4234-8234-123456789abc.zip",
      "name": "Tools",
      "description": "Optional tools",
      "os": "any",
      "originalFilename": "tools.zip",
      "size": 12345
    }]
  }
}
```

Each `path` names an embedded `library-files/<lowercaseUUID>.zip`; `size` is
that nested ZIP's byte size. `os` is `windows`, `linux`, `macos`, or `any`.
New main-app exports include `items: []` when there are no linked files. Legacy
archives without the extension are accepted, but malformed extensions and
unsupported versions are rejected. At most 256 attachments are allowed within
the overall 1,000 ZIP-record and 1,000,000-byte manifest limits; existing transfer
limits still apply. Library ZIPs are opaque payloads, not recursively extracted
or malware-scanned.

The repo stores and downloads the original outer ZIP and preserves the
extension in manifest responses. There is no separate library-file browse API,
library table, or attachment download endpoint here. Name/icon edits can make
ordinary served metadata differ from the embedded manifest; all `libraryFiles`
descriptors/metadata must still match the embedded ZIP.

Main-app direct imports and registered-repo imports restore fresh library rows,
stored files, and links to the new game/server. Source IDs are not portable;
separate imports do not deduplicate or preserve cross-export sharing. Only files
linked to the exported record are included. Attachments do not add runtime,
agent-install, inheritance, or server-config behavior. Detaching a restored file
does not delete its library entry or revoke its public main-app download.

Missing linked library source files fail main-app export. This strictness does
not change legacy server-export skipping of missing raw archives/config files.
Restart the main app and repo after updating to load this support; no new
database migration is required for the extension. Direct main-app game imports
use `REPO_IMPORT_MAX_BYTES` (64 GiB default) and existing repo-import extraction
budgets, with `HTTP_TRANSFER_TIMEOUT_MS` for HTTP ingestion; remote imports
retain `REPO_IMPORT_TIMEOUT_MS`.

### Manual edits and re-ingest

Name changes made through the update endpoint live in the database and stored
manifest only; they are not written back to the source archive. Re-ingesting a
changed archive for the same game — uploading a different zip, or running
`bun run scan` after replacing the file on disk — rebuilds the row and image
directory from that archive's manifest, overwriting manual name edits.
Re-uploading a byte-identical archive is a no-op and leaves manual edits
untouched. Manual edits are serialized per game id together with ingests and
deletes, so a rename cannot interleave with a concurrent ingest or delete of
the same game. The admin form's name and icon edits follow the same rule.

Server renames follow the same rules: `PATCH /servers/:id` edits the stored
manifest only, and re-ingesting a changed server archive overwrites the edit.

## Security notes

- **Optional authentication.** Set `REPO_AUTH_TOKEN` to require a bearer token
  on the `/games` and `/servers` JSON write endpoints (`POST`, `PATCH`,
  `DELETE`) and HTTP Basic auth on the admin UI (`/`, `/games/:id/edit`,
  `POST /games/:id`). The admin pages never render or embed the token. JSON API
  reads stay public. When no token is set the service is open, so it is intended
  for trusted LAN use only; do not expose it to the public internet without a
  token.
- **Admin UI hardening.** Every value interpolated into the server-rendered
  HTML is escaped, and admin responses set `Cache-Control: no-store`,
  `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, and a restrictive Content-Security-Policy. The pages
  also carry a `noindex` robots meta tag.
- **Admin Basic auth.** When `REPO_AUTH_TOKEN` is configured, every admin route
  requires HTTP Basic credentials matching that token; the token may be sent as
  either the username or the password. Browsers cache the credentials per origin
  and resend them for the same-origin form POST. Missing or wrong credentials
  return `401` with `WWW-Authenticate: Basic realm="lanNexus2 Repo admin"`, and
  the token is never rendered in HTML or error pages. Basic credentials are
  base64, not encrypted, so use a TLS reverse proxy beyond a trusted LAN. JSON
  write endpoints still use `Authorization: Bearer <token>`.
- **Same-origin protection.** A mutating admin form submission that carries an
  `Origin` header must also carry a matching `Host` header, and the host must be
  the configured `REPO_PUBLIC_URL` host or a loopback/private/link-local/
  `.local` address; otherwise the request is rejected with `403`. Requests
  without an `Origin` header (non-browser clients) are unaffected. This is CSRF
  defense, not authentication; HTTP Basic auth protects the admin routes.
- **Icon upload validation.** Admin icons are limited to 5 MB and accepted only
  when magic bytes identify PNG, JPG, WebP, or GIF. The client filename and MIME
  type are ignored; the stored name is server-generated under
  `images/<game-id>/`.
- **Admin form limits.** The edit form is parsed with `@fastify/busboy` 3.2.6
  and capped at 1 file, 2 fields, 10 parts, 5 MB per file, and a 5 MB + 16 KB
  whole-body ceiling. Oversized or malformed bodies are rejected and staged
  temporary files are removed.
- **Upload and zip-bomb limits.** Uploads are capped by `REPO_MAX_UPLOAD_BYTES`;
  oversized streamed bodies can occupy temporary disk space before rejection.
  Selected-entry decompression is bounded per entry, in total per pass, and by
  entry count (`REPO_ZIP_MAX_ENTRY_BYTES`, `REPO_ZIP_MAX_TOTAL_BYTES`,
  `REPO_ZIP_MAX_ENTRIES`). These per-operation limits are not filesystem quotas;
  monitor available disk space separately.
- **Path traversal / zip-slip defenses.** Zip entry names are rejected when they
  contain NUL bytes, absolute paths, backslashes, drive letters, or `.` / `..`
  segments. Extracted images must be single-segment filenames with allowlisted
  extensions. Image requests validate the id and filename and confirm via
  `realpath` that the target stays within the game's image directory.
- **Download hardening.** Archives are served with
  `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
  Images are also served with `nosniff`.

## Testing

```bash
bun test              # run the test suite
bun run typecheck     # tsc --noEmit
```

Tests use temporary databases and storage directories and do not touch the
real `.env` or `data/repo.db`.
