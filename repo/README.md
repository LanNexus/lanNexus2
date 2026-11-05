# lanNexus2 Repo

A standalone Bun + Hono + SQLite service that ingests lanNexus2 game-export
archives, indexes their manifest metadata, and serves a REST API for browsing
and downloading them. Alongside the API it ships two self-contained HTML
surfaces: a minimal plain-HTML admin console at `/` for listing games and
editing their names or icons, and a browser upload page at `/upload`.

## Requirements

- Bun 1.x (uses the built-in `bun:sqlite` driver)

## Quick start

```bash
bun install
cp .env.example .env
bun run dev
```

The server listens on `http://localhost:4000` by default.

On first run, if the database contains no games, the server automatically runs
a scan of `REPO_ZIPS_DIR` so a fresh clone with archives already on disk is
immediately usable.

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
| `REPO_IMAGES_DIR` | `./images` | Directory where extracted export images and admin-uploaded icons are stored as `<game-id>/<file>`. |
| `REPO_TMP_DIR` | `./tmp` | Scratch directory for uploads and staged ingest files. |
| `REPO_PUBLIC_URL` | `http://localhost:4000` | Public base URL used to build absolute image and download URLs in API responses. Trailing slashes are stripped. |
| `REPO_CORS_ORIGIN` | _(unset)_ | When set, enables CORS for exactly this origin. When empty, CORS is disabled. |
| `LOG_LEVEL` | `info` | Log level: `debug`, `info`, `warn`, or `error`. |
| `NODE_ENV` | `development` | Runtime mode: `development`, `test`, or `production`. In production, unexpected errors return a generic message and omit stack traces from logs. |

See `.env.example` for a ready-to-edit template.

## Storage layout

```
zips/<game-id>.zip       ingested game archives
images/<game-id>/<file>  images extracted from the export archive
images/<game-id>/icon-<uuid>.<ext>
                         icons uploaded through the admin UI
data/repo.db             SQLite database
```

`images/<game-id>/` therefore holds both manifest-referenced export images and
server-generated admin icons. Icon filenames are assigned by the server; the
client-provided filename is never used.

`zips/`, `images/`, `data/`, and `tmp/` are gitignored, along with `.env`,
`node_modules/`, `dist/`, `*.log`, and `coverage/`.

## CLI

### Scan

```bash
bun run scan              # human-readable summary
bun run scan --json       # machine-readable JSON summary
bun run scan --no-prune   # index without deleting rows for missing zips
```

Walks `REPO_ZIPS_DIR`, indexes every valid archive, normalizes each filename to
its manifest id, and prunes database rows whose archive file is gone. Pass
`--no-prune` to skip pruning. Orphaned image directories are removed too. Files
must match `^[A-Za-z0-9_-]+\.zip$` to be considered.

The summary contains:

| Field | Meaning |
|---|---|
| `scanned` | Zip files found in the directory. |
| `ingested` | Newly indexed games (including re-ingests with changed content). |
| `skipped` | Games already present with the same content hash. |
| `pruned` | Database rows removed because their zip file disappeared. |
| `errors` | Files or rows that could not be processed. |

The command exits with code 1 when any errors occurred. It cannot run while the
server is up: the server holds `tmp/repo.lock` for its lifetime, and the scan
exits if that lock is already held.

## API

All endpoints are unauthenticated. The service is intended for trusted LAN use
only.

```bash
curl http://localhost:4000/games
```

### GET /health

Public. Liveness check.

**Response 200**

```json
{ "status": "ok", "timestamp": "2026-01-01T00:00:00.000Z" }
```

### GET /upload

Returns a single self-contained HTML page (inline CSS and script, no external
assets) with a ZIP upload form and a compact list of indexed games. The form
submits to `POST /games` and reads `GET /games` same-origin; the list shows up
to 100 entries ordered by name.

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

Ingests a game export.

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

### POST /games/:id

Processes a manual edit submitted by the admin form. This is distinct from
`POST /games` above, which ingests a new archive.

Request: `multipart/form-data` with either or both fields:

| Field | Type | Description |
|---|---|---|
| `name` | text | New display name. Trimmed, maximum 255 characters. Required when no icon is supplied. |
| `icon` | file | Replacement icon. PNG, JPG, WebP, or GIF, hard-limited to 5 MB. Leave empty to keep the current icon. |

The body is streamed through busboy with hard limits: one file, a 5 MB icon,
two fields, ten parts, and a whole-body ceiling of 5 MB plus 16 KB. Oversized
or truncated uploads, extra fields or parts, malformed bodies, and bodies over
the ceiling are rejected; when an icon part was present, the error is reported
as an oversized icon. Icon contents are validated by magic bytes; client
filenames and MIME types are ignored. When an icon is replaced, the old
server-stored icon file is deleted unless another image field in the manifest
still references it.

Responses:

- `303 See Other` — saved; redirects to `/games/<id>/edit?saved=1`.
- `400` — validation failed; re-renders the edit form with an inline error.
- `403` — browser submission rejected because the Origin/Host pair is missing,
  mismatched, or the Host is neither the configured public host nor a LAN
  address; requests without an Origin header (non-browser clients) are allowed.
- `404` — unknown or invalid id (HTML response).

```bash
curl -X POST http://localhost:4000/games/game-a \
  -F "name=New name" \
  -F "icon=@./new-icon.png"
```

### DELETE /games/:id

Deletes the game's zip, extracted image directory, and database row.

**Response 204** with an empty body.

```bash
curl -X DELETE http://localhost:4000/games/game-a
```

## Admin UI

`GET /` serves a minimal plain-HTML admin surface for managing the library from
a browser. It lists every indexed game with its icon thumbnail, name, type, and
status, and links to an edit form at `/games/:id/edit`. When no games are
indexed it shows an empty state.

| Route | Purpose |
|---|---|
| `GET /` | Game list with Edit links. |
| `GET /games/:id/edit` | Edit form pre-filled with the current name and an icon preview. Unknown or invalid ids return an HTML 404. |
| `POST /games/:id` | Processes the form; see the API reference above. |

The edit form has two fields:

- `name` — required text input, maximum 255 characters.
- `icon` — optional file input accepting PNG, JPG, WebP, or GIF up to 5 MB.
  Leave it empty to keep the current icon. Uploaded files are validated by
  magic bytes and stored under server-generated `icon-<uuid>.<ext>` names;
  client filenames are never used.

A successful save redirects to `/games/<id>/edit?saved=1`, which re-renders the
form with a confirmation notice. A validation failure re-renders the form with
status `400` and an inline error message. The pages are plain HTML with inline
CSS and no JavaScript.

When an Origin header is present, the Host header must be present, its host must
match the Origin host, and the host must be either the configured public host
(`REPO_PUBLIC_URL`) or a loopback, private, link-local, or `.local` LAN address;
otherwise the submission is rejected with `403 FORBIDDEN`. This blocks ordinary
cross-site posts and DNS-rebinding attempts that point an attacker-controlled
public hostname at the service, provided `REPO_PUBLIC_URL` matches the real
public host. It is not a complete substitute for authentication: the service
remains unauthenticated, so any non-browser client that can reach it directly
may still make changes. Requests without an Origin header (non-browser clients
such as curl) are unaffected.

## Response format

Responses are flat objects. There is no `success` boolean and no `data` wrapper.

Errors use a flat `{ message, code }` shape. Validation failures add a
`details` field with field-level information.

| Code | Status | Meaning |
|---|---|---|
| `BAD_REQUEST` | 400 | Generic bad request. |
| `VALIDATION_ERROR` | 400 | Request or manifest failed validation (`details` included). |
| `NOT_FOUND` | 404 | Resource does not exist. |
| `FORBIDDEN` | 403 | Browser mutation rejected by the Origin/Host check. |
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
ingest rolls back the previous zip and images.

### Manual edits and re-ingest

Name and icon changes made through the admin UI or the update endpoints live in
the database and stored manifest only; they are not written back to the source
archive. Re-ingesting a changed archive for the same game — uploading a
different zip, or running `bun run scan` after replacing the file on disk —
rebuilds the row and image directory from that archive's manifest, overwriting
manual name and icon edits; uploaded icon files are removed along with the old
image directory. Re-uploading a byte-identical archive is a no-op and leaves
manual edits untouched. Manual edits are serialized per game id together with
ingests and deletes, so a rename or icon upload cannot interleave with a
concurrent ingest or delete of the same game.

## Security notes

- **No authentication by design.** The admin UI and API remain open, matching
  the rest of the service. They are intended for trusted LAN use only; do not
  expose the service to the public internet without adding authentication.
- **Same-origin form submissions.** The admin form endpoint checks browser
  submissions: when an `Origin` header is present, the `Host` header must be
  present, its host must match the Origin host, and the host must be either the
  configured public host (`REPO_PUBLIC_URL`) or a loopback, private, link-local,
  or `.local` LAN address; otherwise it returns `403 FORBIDDEN`. This blocks
  ordinary cross-site posts and DNS-rebinding attempts that use an
  attacker-controlled public hostname, provided `REPO_PUBLIC_URL` matches the
  real public host. Because the service has no authentication, any non-browser
  client that can reach it directly may still make changes; authentication is
  the longer-term boundary. Requests without an `Origin` header (non-browser
  clients) are unaffected.
- **Path traversal / zip-slip defenses.** Zip entry names are rejected when they
  contain NUL bytes, absolute paths, backslashes, drive letters, or `.` / `..`
  segments. Extracted images must be single-segment filenames with allowlisted
  extensions. Image requests validate the id and filename and confirm via
  `realpath` that the target stays within the game's image directory.
- **Icon upload validation.** Icon uploads are parsed as a stream by busboy with
  hard limits (one file, 5 MB per icon, two fields, ten parts, and a 5 MB plus
  16 KB whole-body ceiling), sniffed by magic bytes (PNG, JPG, WebP, or GIF),
  and stored under server-generated filenames inside the game's image
  directory. Client filenames and MIME types are ignored, so they cannot
  influence storage or serving.
- **Download hardening.** Archives are served with
  `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
  Images are also served with `nosniff`.
- **HTML hardening.** Dynamic values in HTML pages are rendered through an
  escape helper or client-side DOM APIs (`textContent`); no user-controlled
  string is concatenated into markup. Admin responses additionally carry
  `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and a restrictive
  Content-Security-Policy. The admin pages use no JavaScript.

## Testing

```bash
bun test              # run the test suite
bun run typecheck     # tsc --noEmit
```

Tests use temporary databases and storage directories and do not touch the
real `.env` or `data/repo.db`.
