# lanNexus2 Repo

A standalone Bun + Hono + SQLite service that ingests lanNexus2 game-export
and game-server export archives, indexes their manifest metadata, and serves a
REST API for browsing and downloading them.

## Requirements

- Bun 1.x (uses the built-in `bun:sqlite` driver)

## Quick start

```bash
bun install
cp .env.example .env
bun run dev
```

The server listens on `http://localhost:4000` by default.

On first run, an empty games table triggers a scan of `REPO_ZIPS_DIR` and an
empty servers table triggers a scan of `REPO_SERVER_ZIPS_DIR`, so a fresh clone
with archives already on disk is immediately usable.

## Optional Docker setup (repo only)

Requires Docker Engine and Docker Compose v2; Bun is included in the image.
This starts only the repository API, not the main app, web client, or agent.
Run from `repo/`:

```bash
cp .env.example .env
# Edit .env before starting (see below).
docker compose up -d --build
```

Set a strong, random `REPO_AUTH_TOKEN` in `.env`. **A blank token means public
writes**, including uploads and deletion; reads are always public. Set
`REPO_PUBLIC_URL` explicitly to the externally reachable repo URL, including
the published port or reverse-proxy HTTPS address. For local-only use, set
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
Use a TLS reverse proxy beyond a trusted LAN; a bearer token does not encrypt
HTTP traffic. For large archives, provision disk headroom on the Docker volume's
backing filesystem and configure proxy body limits, buffering, and timeouts;
see [Large-transfer deployment](#large-transfer-deployment).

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
| `REPO_PUBLIC_URL` | `http://localhost:4000` | Public base URL used to build absolute image and download URLs in API responses. Trailing slashes are stripped. |
| `REPO_CORS_ORIGIN` | _(unset)_ | When set, enables CORS for exactly this origin. When empty, CORS is disabled. |
| `REPO_AUTH_TOKEN` | _(unset)_ | When set, write endpoints (`POST /games`, `PATCH /games/:id`, `DELETE /games/:id`, `POST /servers`, `PATCH /servers/:id`, `DELETE /servers/:id`) require `Authorization: Bearer <token>`. Reads stay public. When empty, writes are open. |
| `REPO_MAX_UPLOAD_BYTES` | `68719476736` | Maximum uploaded outer export ZIP size (64 GiB); enforced while streaming to temporary storage. The listener allows an additional 1 MiB for multipart framing. |
| `REPO_ZIP_MAX_ENTRY_BYTES` | `536870912` | Maximum decompressed size of a selected ZIP entry (512 MiB); manifests have a separate 1,000,000-byte cap. |
| `REPO_ZIP_MAX_TOTAL_BYTES` | `2147483648` | Maximum combined decompressed size across selected entries in a single pass (2 GiB). Nested installation archives are not decompressed. |
| `REPO_ZIP_MAX_ENTRIES` | `1000` | Maximum central-directory records, including skipped entries and directories. |
| `REPO_TRANSFER_TIMEOUT_MS` | `21600000` | Upload and ingestion deadline (6 hours). Streamed responses use a 255-second idle timeout rather than this total deadline. |
| `LOG_LEVEL` | `info` | Log level: `debug`, `info`, `warn`, or `error`. |
| `NODE_ENV` | `development` | Runtime mode: `development`, `test`, or `production`. In production, unexpected errors return a generic message and omit stack traces from logs. |

See `.env.example` for a ready-to-edit template.

## Large-transfer deployment

The repository stores outer game/server export ZIPs, which contain a nested
installation archive plus metadata and, where applicable, images or configs.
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

The main app streams exports to browser downloads directly, without an in-memory
browser Blob. Uploading to a registered repo first writes a temporary export on
the main app host, then streams that file to the repo. Main-app server imports
stream extracted files to disk rather than buffering whole archives.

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

Reads are public. When `REPO_AUTH_TOKEN` is set, the write endpoints
(`POST /games`, `PATCH /games/:id`, `DELETE /games/:id`, `POST /servers`,
`PATCH /servers/:id`, `DELETE /servers/:id`) require an
`Authorization: Bearer <token>` header; requests with a missing or invalid token
receive `401` with `{ "message": "Invalid or missing auth token", "code": "UNAUTHORIZED" }`.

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

## Response format

Responses are flat objects. There is no `success` boolean and no `data` wrapper.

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
- Additional manifest fields are preserved verbatim.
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
  `status`, `archive_filename`, `configs`) are strictly validated; everything
  else is preserved verbatim.
- The whole zip is stored under `server-zips/<server-id>.zip`. Nothing is
  extracted, so there is no image directory and no orphan cleanup.
- Re-uploading an identical archive (same sha256) is a no-op that returns
  `200 OK`.

### Manual edits and re-ingest

Name changes made through the update endpoint live in the database and stored
manifest only; they are not written back to the source archive. Re-ingesting a
changed archive for the same game — uploading a different zip, or running
`bun run scan` after replacing the file on disk — rebuilds the row and image
directory from that archive's manifest, overwriting manual name edits.
Re-uploading a byte-identical archive is a no-op and leaves manual edits
untouched. Manual edits are serialized per game id together with ingests and
deletes, so a rename cannot interleave with a concurrent ingest or delete of
the same game.

Server renames follow the same rules: `PATCH /servers/:id` edits the stored
manifest only, and re-ingesting a changed server archive overwrites the edit.

## Security notes

- **Optional write authentication.** Set `REPO_AUTH_TOKEN` to require a bearer
  token on the `/games` and `/servers` write endpoints (`POST`, `PATCH`,
  `DELETE`). Reads stay public. When no token is set the service is open, so it
  is intended for trusted LAN use only; do not expose it to the public internet
  without a token.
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
