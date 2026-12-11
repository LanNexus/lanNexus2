# lanNexus2

A LAN game launcher: a central hub that organizes games, manages players, runs the event, and manages dedicated game servers across agents. The project is made up of the following services:

| Service | Directory | Stack | Default URL |
|---|---|---|---|
| **API** | `server/` | Bun + Express + Drizzle ORM + SQLite | `http://localhost` (port 80) |
| **Web client** | `client/` | Vue 3 + Pinia + Vite + TypeScript | `http://localhost:5173` |
| **Game repo** | `repo/` | Bun + Hono + SQLite | `http://localhost:4000` |
| **Agent** | `agent/` | Bun | agent HTTP API on `http://localhost:3001` |

Everything runs as plain processes on the host. There is no Docker, database server, or container orchestration to set up.

## Prerequisites

- [Bun](https://bun.com) 1.x (required by `server/`, `repo/`, and `agent/`)
- Node.js 18+ and npm (required by `client/`)

## Quick start

Open a terminal per service.

**1. API** (`server/`)

```bash
cd server
bun install
bun run dev
```

The development server listens on `http://localhost:3000` by default. Set
`PORT` in `server/.env` to use another API port. On first start the server
creates `server/data/lannexus2.db` and applies migrations automatically.

**2. Web client** (`client/`)

```bash
cd client
npm install
npm run dev
```

Vite serves the app at `http://localhost:5173` and proxies `/api`, `/uploads`,
and `/ws` to API port 3000 by default. Vite reads the same `PORT` setting for
its proxy target; its own port stays 5173. Restart both services after changing `PORT`.

Signed-in web clients automatically connect to `/ws` for live game creation,
updates, and deletion. Game lists retain their filters and pagination, and loaded
games are refreshed after reconnecting. `/ws-events` is the admin event monitor;
it does not need to be open for live updates.

### Desktop game tracking

The game detail **Play** control opens a `lannexus://play` link containing the
game ID and this server's stable ID, without browser credentials. The updated
desktop launcher must already be connected to the same server and verifies that
the game is in its current catalog before showing a two-second cancellation window. Rejected
requests do not create web play sessions. Linux requires the desktop entry to be
registered; Windows requires the updated installer. macOS link handling is not
yet supported. Browser and desktop sessions can belong to different users.

The native client reports game runs over the same authenticated `/ws` connection.
It sends `tracking:start`, `tracking:heartbeat` (every 30 seconds), and
`tracking:stop`, each with `{ "runId": "<UUID>", "gameId": "<game ID>" }` in
`payload`. The `runId` belongs to the game run, not the socket. The desktop
client derives it from a persisted installation ID, server/player/game, PID and
process creation time, preserving it across desktop restarts without confusing
reused PIDs. Desktop shutdown leaves a running game to reconnect or time out;
it does not report a game stop.
The server checks player ownership; a run ID is not a credential.

Starts and stops are idempotent. Reconnecting resends active runs and pending
stops with their original IDs. After two minutes without a report, a run is
marked inactive at its last heartbeat. The same run can subsequently resume the
same database row, including after a server restart, without counting the expired
offline gap. Explicitly stopped runs cannot resume. Runs use confirmed playtime
in the sessions page and dashboard; manual web start/end sessions retain their
existing wall-clock behavior. These intervals are fixed, not environment settings.
Migrations apply automatically on the next API start.

Signed-in viewers of `/sessions` subscribe over `/ws` using
`sessions:subscribe` with `{ page, perPage, mode?: "active" }`. The server sends
`sessions:snapshot` containing `items`, `meta`, and `stats` immediately and after
each start, heartbeat, stop, or timeout. Changing filters/pages resubscribes;
leaving sends `sessions:unsubscribe`. Reconnecting restores the subscription.
There is no polling or full-page loading screen between updates. Disconnected
viewers retain the last snapshot with a connection status indicator.

Desktop and non-admin clients can only browse and access `Published` games.
Drafts remain available to admins signed into the web client, but not desktop
sessions (including admin accounts). Unpublishing a game removes it from live
client libraries and blocks its details, archive downloads, key claims, and
new play sessions or server starts. Files already downloaded to a desktop
cannot be revoked by the server.

When editing a game, use **Images > Pick Artwork** to browse SteamGridDB cards,
banners, logos, and icons in separate tabs. Add a SteamGridDB API key under **Admin > Integrations**.
The picker uses the linked SteamGridDB game or lets you search for another match.
Only selected images are replaced, downloaded locally, and applied when you
click **Save Changes**; canceling the picker leaves the form unchanged.

**3. Game repo** (`repo/`, optional)

```bash
cd repo
bun install
bun run dev
```

Serves the repo API on `http://localhost:4000` under `/games` and `/servers`. If the database is empty on first run, it automatically scans `REPO_ZIPS_DIR` and `REPO_SERVER_ZIPS_DIR` so archives already on disk are indexed immediately. Set `REPO_AUTH_TOKEN` in `repo/.env` to require a bearer token on write endpoints; reads stay public. Admins can upload local games and servers to a registered repository and remove them from the client's repository pages. See `repo/README.md` for details.

Game and server exports record the exporting lanNexus2 application version.
Before a repository import, the web client compares it with the local application:
an older major version or a newer major/minor version requires confirmation; patch
differences are ignored. Older exports without a version, malformed versions,
and prerelease versions are shown as unknown and also require confirmation.
These warnings are advisory, not a compatibility guarantee or an API import
restriction. An archive can change between the check and the import.

In a repository item's version history, admins can import a selected revision
as a new local copy. The compatibility check uses that revision's manifest, and
the background import verifies its generation, digest and size against repository
history before downloading the immutable archive. A changed or unavailable
selection fails rather than falling back to latest. Ordinary imports retain their
existing latest-revision behavior.

Admins can check one imported item with `GET /api/v1/games/:id/repository-upgrade`
or `GET /api/v1/servers/:id/repository-upgrade`. Responses are no-store and
contain `{ status, current: { generation, revision, digest }, latest }`;
`latest` is null when no valid remote revision was selected, and current fields
can be null for older imports. Status is `not_tracked` for incomplete provenance,
`unsupported` for a legacy repository with a matching manifest, `missing` when
the remote item is absent, `recreated` when its generation changed, `up_to_date`
when revision and digest match, or `update_available` when the same generation
has a higher revision. `unavailable` covers a deleted/unreachable repository,
invalid data, an equal revision with a different digest, or a remote revision
older than the local one. Local item absence returns 404; only admins can check.
Checks fetch only the selected item's latest revision list, plus a bounded legacy
manifest only on list 404. They do not modify records, verify local files, or
perform upgrades, and a result can become stale immediately.

Game uploads run in the background after acceptance: closing or refreshing the
browser does not cancel them. Pending uploads appear in the repository game
list, with status restored on reconnect (no percentage or automatic retry).
An API restart loses upload history and does not resume work; check the remote
repository before retrying an uncertain upload. This applies only to game
uploads, not imports or server uploads.

The main app accepts raw game/server archives up to 50 GiB by default; outer
export ZIP transfers have a 64 GiB budget and six-hour deadlines. Exports stream
as ZIP64, even for small files, directly to browser downloads without a Blob; repo uploads stage a
temporary export on the main app host before streaming it to the repo.
Allow free disk space for multiple source, temporary, and imported copies on
both hosts. Configure proxy body limits and timeouts for long transfers; uploads
cannot resume after interruption. Two-transfer process-local admission and
free-space checks are not reservations or disk quotas, and crash leftovers have
no automatic janitor. Metadata, image, and config-editor caps remain independent,
and the agent's separate 15 GiB installation archive limit is unchanged.
A full 50 GiB transfer has not yet been verified. See
[large-transfer deployment](repo/README.md#large-transfer-deployment).

**4. Agent** (`agent/`, optional, run on each game host)

```bash
cd agent
bun install
bun run start -- --name "Living Room PC"
```

The agent discovers the controller by UDP broadcast on first start, then reuses
its saved URL. Use `--server` or `AGENT_SERVER` to select a controller explicitly.
Lifecycle commands run over WebSocket and require HTTPS or
`--allow-insecure-execution` on a trusted LAN. See [agent setup](agent/README.md).
For SteamCMD installs, install SteamCMD and its dependencies on the agent host and configure its absolute executable path with `--steamcmd-path` or `AGENT_STEAMCMD_PATH`. In the dedicated server editor, select SteamCMD under Archive and enter the dedicated server App ID. No ZIP is required: the agent downloads the app with anonymous login and then runs the server's saved Blockly Install script. The agent and server must both be updated. Only anonymously available apps are supported; the existing 60-minute install timeout applies. Real Steam downloads and native Windows SteamCMD execution have not been verified.

## File Library

Open `/files` to browse and download public files, with search and an OS filter.
Admins can upload ZIP files with a name, description, and required OS selection:
`windows`, `linux`, `macos`, or `any`. OS is descriptive metadata, not a
compatibility check. Use **Edit** on a library entry to change its details or
replace its ZIP. The existing download link and all game/server attachments
continue to point to that entry.
Files are public, not secret storage. ZIP validation checks container sanity
only; it does not extract files, fully verify CRCs, or scan for malware.

Admins can link existing library files to multiple games and servers using
**Files** on each existing record's **Edit** page. Create the record first;
detail pages provide downloads. Linking and detaching take effect immediately,
independently of saving the form. Detach removes only the link: it does not
delete the file or revoke public downloads. Files remain public even when linked
to a Draft game. Deleting a game or server removes its links, not shared files.
Game and server exports include their linked library ZIPs and metadata. Direct
imports and repository round trips restore fresh library entries and links;
each import makes independent copies, without deduplication or shared source
IDs. Unattached files are not exported. Attachments are not inherited and do not
affect installation, launch, agents, or server configs.

Admins can directly import a game export with multipart
`POST /api/v1/games/import` (field `file`, returns `201` with the new game).
There is no frontend game-import page. Server exports use the existing
`POST /api/v1/servers/import` endpoint with the same field.
Direct game import uses the existing `REPO_IMPORT_MAX_BYTES` outer ZIP cap
(64 GiB default) and repo-import extraction budgets. Its HTTP deadline is
`HTTP_TRANSFER_TIMEOUT_MS`; remote imports keep `REPO_IMPORT_TIMEOUT_MS`.

Exports carry a versioned `libraryFiles` manifest extension, including an empty
list when no files are linked. Older exports without it remain importable;
malformed or unsupported extensions are rejected. Up to 256 attachments fit
within the existing 1,000 ZIP-record and 1,000,000-byte manifest limits. Nested
library ZIPs are copied, not recursively extracted or scanned for malware.
See the [archive contract](repo/README.md#linked-library-files).
Missing linked library source files fail export; this does not change legacy
server-export skipping of missing raw archives/config files. Restart the main
app and repo after updating; no new database migration is needed for this extension.

Uploads stream to disk without a full-file memory buffer or an application byte
cap. They share the API's two-transfer, process-local admission limit and existing
`HTTP_TRANSFER_TIMEOUT_MS` deadline (six hours by default). Storage, filesystem,
and reverse-proxy limits still apply; uncapped admin uploads can exhaust disk.
Uploads remain browser-request-bound, not background or resumable transfers.
After a failed or lost response, inspect the list before retrying: the file may
already have been saved. Downloads stream as attachments and support byte ranges.

**Repo attachment limits are lower than the outer ZIP limit:** in `repo/.env`,
`REPO_ZIP_MAX_ENTRY_BYTES` defaults to `536870912` (512 MiB per attachment/image)
and `REPO_ZIP_MAX_TOTAL_BYTES` to `2147483648` (2 GiB combined selected metadata,
images, and library attachments). An opaque nested ZIP still counts as selected
outer-entry decompressed content; its contents are not recursively extracted.
The repo's `REPO_MAX_UPLOAD_BYTES` (64 GiB) is a separate outer ZIP cap.
Larger attachments require explicitly raising these existing repo settings;
there are no automatic overrides or new environment variables.

Attachments also consume main-app outer/export and aggregate import budgets
(64 GiB defaults), not the separate 50 GiB raw game/server archive cap. An
uncapped library upload may be too large to export or ingest: the whole operation
fails instead of dropping or truncating attachments. Main-app limits, proxy
limits, deadlines, disk requirements, and transfer admission still apply.
Imports commit the parent, library rows,
and links together, cleaning up newly written files on pre-commit failure;
filesystem cleanup is not crash-atomic.

No File Library-specific environment change is required. Ensure proxy request
body limits, buffering, and timeouts suit large files; a dedicated storage volume,
quota, and disk monitoring are recommended. Library bytes live in
`server/data/library-files`, outside static uploads, and are served only through
the public download endpoint. Very large uploads have not been verified end to end.

## Before Launch

Games have a shared **Before Launch** tab before **Play** for preparation used by
both Play and Join Server. Nullable `prePlay`/`prePlayBlockly` store hook source
and workspace separately from the raw Play/Join pairs. Runtime API/WebSocket
`play`/`join` are composed server-side: hook first, then launch inside a block in
the same invocation scope. Execute them as received, without prepending the hook.
Editors read response-only `playCommand`/`joinCommand` (including explicit null)
and write raw commands through `play`/`join`; only older responses without those
fields need the legacy fallback. Never save a composed response as a raw command.

An absent/blank hook leaves the command unchanged; an absent/blank launch stays
unavailable, never becoming hook-only. Hook failure stops launch; raw `return`
can end the whole script. Hook Set Variable values are accessible in launch,
while launch-local declarations may shadow them. Before Launch has preparation
tools without Run/Agent; game Play/Join have minimal launch toolboxes without
removing existing saved blocks. Before Launch and Join reject Get or Start Server
even nested, shadow or disabled. Dedicated-server operations and lifecycle are
unchanged. Native preparation-helper compatibility remains unverified.

Exports and direct/repo imports preserve raw launch pairs and the hook pair;
older manifests default hook fields to null. Create omission defaults hook fields
to null; omitted PATCH fields remain unchanged and explicit null clears each.
Restart the API normally to apply the included migration; do not migrate the
active database for documentation validation. See
[GAME_RUN_SCRIPTS.md](GAME_RUN_SCRIPTS.md#before-launch-current) for scope and
runtime details.

## Join Server

Games have a separate **Join Server** script tab immediately after **Play**.
Admins compose the client launch with existing Run, executable and server IP/port
blocks. Nullable `join`/`joinBlockly` are independent of Play; dedicated-server
editors and agent commands have no Join. Play/get-or-start acquisition is unchanged;
both game launch operations receive the shared Before Launch hook when configured.
This repo implements editor, persistence, MCP and matchmaking API support, not
the external native selection menu. The separate ClientV2 launcher handles
server-detail Join links using its own authenticated connection.

For a running server, signed-in users can choose **Join server** on its detail
page. The credential-free `lannexus://join` link contains the game ID, stable
controller ID and selected game-server ID, not an IP, port or session token.
The updated ClientV2 launcher must already be connected to that controller and
the game must be in its catalog. After the two-second cancellation window, it
fetches the current Join script and verifies the selected server's connection,
then passes the returned IP and numeric port to the script. Missing scripts,
failed verification and changed connections prevent launching. This link flow
requires a registered Linux or Windows desktop launcher; macOS link handling is
not implemented. Browser and desktop sessions may be different users.

Paths use the default `API_PREFIX`. Browser cookie and desktop bearer sessions
are supported, with existing game visibility rules (desktop admins also cannot
access Draft games):

| Method | Path | Result |
|---|---|---|
| `GET` | `/api/v1/games/:id/servers` | `{ items, meta }`; optional `page`, `perPage` (max 100), `search`, `status` |
| `GET` | `/api/v1/games/:id/servers/:serverId/connection` | Fresh selected-server check; no query parameters |

The list includes inactive/offline/unassigned servers and nullable endpoint/player
fields. `canAttemptJoin` is saved-state eligibility, not health or a free slot.
Immediately before Join, the native client must check the selected server,
validate returned IDs/IP/port, and inject bare `gameServerIp` (string) and
`gameServerPort` (number) into a fresh invocation scope before executing
`game.join` with existing runtime context and administrator-configured arguments.
No new lookup or `getOrStartServer` helper belongs in Join. Missing Join or failed
health prevents launch, without Play fallback or waiting for `server:ready`.

The flat connection response is `{ gameId, serverId, ipAddress, serverPort,
connect, currentPlayers, maxPlayers, queriedAt, verified: true }`. It requires a
running server, online assigned agent and supported GameDig type/query port;
missing type fails closed. It freshly queries the saved agent IP/query port,
rechecks selection/configuration after the probe, and returns the saved launch
port. `connect` brackets IPv6; the legacy Blockly Address block still concatenates
IP + ':' + port and needs care for IPv6 arguments.

Both endpoints are `no-store`, with no install/start/stop, readiness writes or
ready broadcasts. Checks allow 60/session/minute (`429` with `Retry-After`);
process-local admission permits four concurrent probes, one per server, with
`503`/`Retry-After: 1` when busy. Health proves reachability, not process identity,
player capacity or ongoing health. SSRF defaults to deny-private: trusted-LAN
operators must explicitly set `GAMEDIG_SSRF_DENY_PRIVATE=false` in `server/.env`
and restart. This does not repair missing types or incorrect ports.

API/WebSocket/export/repo round trips preserve Join. Omitted create fields and
older manifests default to null; omitted PATCH fields remain unchanged, while
explicit null clears each field. Clear both to remove the pair. The included
migration applies on normal API startup; do not run it against a live database
for documentation verification. See [GAME_RUN_SCRIPTS.md](GAME_RUN_SCRIPTS.md)
for the runtime example and [AGENTS.md](AGENTS.md#selected-server-join) for exact
fields and failure contracts.

## RCON console

For a running server, an administrator can save a protocol, RCON port, and
password on its **Edit** page. These settings save immediately, independently
of **Save Changes**. RCON must already be enabled and configured in the game
server; its RCON port is separate from the GameDig query port and may differ
from the game port. The central server connects directly to the assigned agent's
IP on that TCP port, so network and firewall rules must permit the connection.
Restart the main app to apply the included database migration.

Administrators and moderators can send commands from the **RCON Console** on
the server detail page. RCON grants the privileges of the configured password;
moderators can therefore perform any command it permits. Console output is
kept in the current browser page, not persisted as server logs. Commands are
not retried automatically: if a response is lost, the command may already have
run. Source servers have a known connection-close race that can sometimes run
a command twice even without an application retry.

The initial protocol covers Minecraft Java and Source-style TCP RCON. Other
games may have different or incompatible remote administration protocols. The
underlying client has been tested upstream with Minecraft Java, Paper,
Half-Life 2: Deathmatch, and Counter-Strike: Source; compatibility with other
games is not established by this application. The protocol registry supports
adding separately tested adapters later.

RCON transmits commands and passwords without encryption. Use only a trusted
network or a secure tunnel. The password is stored as plaintext in a separate
SQLite table, protected only by database file permissions; protect backups too.
It is write-only in the API and is not included in server responses, WebSocket
events, clones, or exports. Game configuration files may separately contain the
same password and are not protected by this feature.

## Server configuration

Each game server's **Edit** page defines setting names and types: **Text**,
**Number**, **Boolean**, or **JSON**. Enter and save their values on that server's
**View/detail** page. JSON supports nested objects, arrays, and `null`.

The detail-page editor requires a valid value for every declared field before
saving; there is no **Set value** or unset toggle. Boolean `false` and number `0`
are valid values. This requirement is a frontend editor rule, not API enforcement
of field definitions.

The API stores definitions in optional, nullable `serverConfigFields`, an array
of `{ key, type }` objects with type `text`, `number`, `boolean`, or `json`.
`null` uses legacy inference from existing values; `[]` defines no fields.
Runtime values remain in the `serverConfig` object. Editing definitions never
deletes existing values: removed or renamed fields retain their old values,
and saving values preserves undeclared settings.

Use **Config Files** on an existing server's **Edit** page to upload, download,
or delete files. Create a new server first, then edit it to manage files.
The **View/detail** page offers download links and a per-file **Edit** link that
opens a fullscreen modal at `/servers/:id/configs/:configId/edit`; it does not
offer uploads or deletions. The editor fills the viewport with a compact toolbar
and a single CodeMirror scrolling area, without a second page scrollbar.
Background page scrolling is restored when you leave the editor.
The contents editor opens one UTF-8 text file at a
time, up to 10 MiB (10,485,760 bytes); larger or binary files remain upload/download
only. CodeMirror 6 provides line numbers, Tab indentation, and filename-based
syntax highlighting for JSON, INI/cfg/conf, YAML, XML, TOML, and properties/env
files; other filenames use plain text. Press Escape, then Tab or Shift+Tab to
leave the editor. Highlighting is disabled for large documents or long lines;
the 10 MiB editing limit is unchanged. Large files may be slower to edit.
The loaded BOM and uniform newline
convention are preserved; mixed line endings are normalized to the first loaded
convention on save, with a warning.
**Save file** takes effect immediately. Uploads and deletions also take effect
immediately, independently of **Save Changes**; canceling the server form does
not undo them. A stale revision conflict prevents overwriting another edit;
preserve your draft before reloading the latest contents and retrying.
Saving contents preserves the file's URL and changes future downloads, not copies
already installed or running. Uploaded files are available in the Blockly
**Download Config** block. Files are separate from setting definitions on Edit
and setting values on the detail page.

Attach library ZIPs under **Files**, then use **File > Download File** in a
server Blockly script. The agent saves the selected ZIP under its original
filename in the chosen folder (the install folder by default). Use **Extract
Archive** separately to unpack it. A saved Install script can run without an
archive. If the script uses Download File and no server archive is uploaded,
the agent skips the linked game's archive. After importing a server, verify
and reselect the attachments in its Download File blocks; library IDs are local.

The Blockly **get [key]** expression (`get_config_value`) reads a saved setting
through `getConfigValue(key)` at runtime, without embedding its value in generated
JavaScript. Newly dispatched commands use the latest saved `serverConfig`;
already accepted commands retain their snapshot. **Deploy the updated agent
before using scripts with this block.** See [runtime behavior](agent/LIFECYCLE.md#configuration-values).

Neither settings nor config files are secret storage: values are exposed by the
existing public server API, and uploaded files are public at their upload URLs.

## Database

The API uses SQLite through Bun's built-in `bun:sqlite` driver — a single file, no server to run. It defaults to `server/data/lannexus2.db`; set `DATABASE_PATH` in `server/.env` to change it (relative paths resolve against `server/`; `:memory:` is supported).

Migrations live in `server/src/db/migrations/` and are applied automatically at startup. To apply them manually:

```bash
cd server
bun run db:migrate
```

To generate a new migration after changing a schema file:

```bash
cd server
bun run db:generate
```

`drizzle-kit push` and `drizzle-kit studio` are not available with `bun:sqlite` and have been removed.

## Configuration

The API reads its environment from `server/.env` (Bun loads it automatically). Key variables:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` in source runs; `80` in the standalone build | API port |
| `API_PREFIX` | `/api/v1` | API route prefix |
| `SERVER_NAME` | `LAN Nexus Server` | Name shown in native client discovery |
| `UDP_DISCOVERY_ENABLED` | `true` | Enable the native client UDP discovery responder |
| `DATABASE_PATH` | `./data/lannexus2.db` | SQLite file path (relative to `server/`) |
| `APP_URL` | `http://localhost:5173` | Canonical public URL; `FRONTEND_URL`, `CORS_ORIGIN`, and the default Discord callback use it |
| `CORS_ORIGIN` | _(derived from `APP_URL`)_ | Allowed CORS origin |
| `LOG_LEVEL` | `debug` | Server log level |
| `ARCHIVE_UPLOAD_MAX_BYTES` | `53687091200` | Raw game/server archive upload limit (50 GiB); not the agent install limit |
| `SERVER_IMPORT_MAX_BYTES` | `68719476736` | Server export ZIP import limit (64 GiB) |
| `HTTP_TRANSFER_TIMEOUT_MS` | `21600000` | Incoming HTTP upload/response deadline (6 hours) |
| `REPO_UPLOAD_MAX_BYTES` / `REPO_IMPORT_MAX_BYTES` | `68719476736` | Outer export ZIP upload/download limit for registered repositories (64 GiB) |
| `REPO_UPLOAD_TIMEOUT_MS` / `REPO_IMPORT_TIMEOUT_MS` | `21600000` | Registered-repo upload/import deadlines (6 hours) |

See the [environment setup guide](./ENVIRONMENT.md) for per-service `.env`
files, all supported variables, defaults, and optional integrations.

## Combined server and client build

From the repository root, run:

```bash
bun run build.ts
```

This produces one standalone executable in `dist/`, with Bun, the web client,
database migrations, and default branding embedded. Run `.\dist\lanNexus2.exe`
on Windows or `./dist/lanNexus2` on macOS/Linux. On startup, the server unpacks
its bundled assets into a temporary directory. The optional `.env`, default
SQLite database, and uploads live beside the executable. The app is available
from the API port (default `http://localhost`, port 80). To change it, set
`PORT` in the `.env` beside the executable and restart.

Install the client and server dependencies with `bun install --frozen-lockfile`
in `client/` and `server/` before building.

### GitHub Actions builds

The **Agent build** and **Server build** workflows run on relevant pushes and
pull requests, or manually from the repository's **Actions** tab. Successful
Linux and Windows builds publish downloadable artifacts on the workflow run.
On Linux, extract the `.tar.gz` to get `lanNexus2` or `lannexus-agent`. On
Windows, the artifacts contain `lanNexus2.exe` or `lannexus-agent.exe`. Both
applications embed Bun.

See `AGENTS.md` for the full architecture reference.

## Desktop sign-in

Browser approval, success, and failure pages use the server's branded card
layout and follow the browser's light or dark colour preference.

Administrators can upload or remove a server logo under **Admin > Branding**.
The **Server name** field changes the name in UDP discovery, the desktop API,
the Discord sign-in message, and the header fallback. Leave it blank to use
`SERVER_NAME`. Changes take effect on the next discovery probe without restarting.
PNG, JPEG, WebP, GIF, and SVG images up to 2 MB are accepted. SVG logos must be
self-contained and at most 2048 by 2048 pixels; they are converted to PNG before
storage so active SVG content is never served to browsers. The logo
replaces the server-name label on the right of all desktop sign-in pages;
removing it restores the name. Branding is stored in the API's SQLite database
and persists across restarts, so include the database in backups.

The desktop keeps its own display name and avatar. Each API server has a
persistent instance ID in its database and owns its accounts, permissions and
sessions independently.

Desktop sign-in accounts are included in **Admin > Users**. Use **Refresh users**
to reload accounts created while that page was open; the list is not live-updated.

- With Discord configured, the desktop opens the system browser to approve
  sign-in using this server's Discord application. Existing linked accounts are
  reused, including administrator permissions. No Discord password or OAuth
  token is returned to the desktop.
- Without Discord configured, the desktop automatically creates a basic player
  without an email or password. A random reconnect credential identifies the
  same player on subsequent connections; machine IDs and names are not trusted
  as credentials. Basic players must link a verified account before promotion
  to staff; basic sign-in can never access an administrator account.
- The desktop stores per-server sessions and basic reconnect credentials in
  Windows Credential Manager. Server bookmarks and the local profile are not
  secrets. Disconnect retains saved credentials; forgetting a server removes
  them and attempts server-side revocation.
- Saved sessions reconnect without opening a browser. Expired Discord sessions
  require browser sign-in again. Discord failure never silently falls back to a
  basic account.

Use HTTPS, including on LANs: Windows credential storage protects credentials
at rest, not traffic over HTTP. Set the reachable API callback URL under
**Admin > Integrations** and register that exact URL in Discord's developer portal.
The browser and desktop must reach the same API/database instance. Desktop
sign-in can connect to the API through a different hostname (for example, its
discovered LAN IP) because OAuth state is bound to the pending desktop sign-in
on the server. The callback itself must still reach the same API; a remote
desktop cannot use a callback configured as `localhost`. Regular web sign-in
continues to require the same hostname for the initial request and callback
because it uses a browser state cookie.

Desktop protocol version 1 (all paths are relative to `API_PREFIX`):

| Method | Path | Purpose |
|---|---|---|
| GET | `/auth/config` | Public server ID, name, mode (`basic`/`discord`) and protocol version |
| POST | `/auth/desktop/basic` | Create/reconnect with `{ reconnectToken, displayName, avatarOptions? }` |
| POST | `/auth/desktop/start` | Begin Discord approval with `{ displayName, avatarOptions?, reconnectToken? }` |
| GET | `/auth/desktop/verify/:id` | Browser confirmation page with a direct Discord authorization link |
| POST | `/auth/desktop/poll` | Redeem with `{ requestId, pollSecret }`; poll every two seconds |
| POST | `/auth/desktop/cancel` | Cancel using the same request credentials |
| POST | `/auth/desktop/forget` | Revoke the current bearer session and optional owned reconnect credential |
| GET | `/auth/me` | Validate a saved bearer session and fetch the account/role |
| PUT | `/auth/profile` | Update the authenticated user's local display name/avatar on the server |

Basic reconnect credentials are 32 random bytes encoded as 64 lowercase hex
characters, generated and saved securely before the first request. Retrying
creation with the same credential reuses the same account. Session and reconnect
credentials are hashed in the database. Browser cookie sessions and desktop
bearer sessions use separate session kinds; they are not interchangeable.

Desktop clients connect to `/ws` on the selected server with their scoped
`Authorization: Bearer <session>` upgrade header; browser clients use their
session cookie. The same authentication policy applies to HTTP and WebSockets.
After authentication, `connection:ready` confirms the connection. Game changes
arrive as `{ type, payload }`: `game:created` and `game:updated` contain the full
game resource; `game:deleted` contains `{ id }`. Clients should reload the
catalogue on connection/reconnection to recover missed changes. Sessions are
revalidated on heartbeat; invalid/revoked sessions close with code `4001`.

Discord requests expire after five minutes, have private polling secrets, and
can be redeemed only once. The browser approval URL contains no session or
polling credential. Creating requests and basic accounts is rate-limited.

If Discord is enabled after basic accounts have joined, a desktop can supply its
saved basic reconnect credential during Discord sign-in. After verification,
play history, claimed keys and event memberships move transactionally to the
verified account, duplicate memberships are collapsed, and the old basic
account and its sessions are removed. Reconnect credentials remain revoked
tombstones and cannot later access the verified account.

Existing email/password website login remains unchanged. Old machine IDs alone
cannot recover account ownership; the desktop must use this protocol instead
of `/api/auth/machine-login`. Losing a basic reconnect credential means creating
a new basic player; there is no password-reset workflow for basic accounts.

Back up the stopped server's database before upgrading. Startup applies the
included migrations, preserving existing accounts and player history while
allowing basic accounts to have no email.

Avatar rendering treats explicit glasses, beard and hair selections as always
visible unless their corresponding `*Probability` is supplied. This keeps
desktop profile options (which may omit probabilities) consistent with desktop
previews. Explicit null/empty selections hide that feature; omitted selections
retain DiceBear's random defaults. Existing saved profiles need no migration.
Web avatar URLs include a renderer revision to invalidate images cached before
visibility fixes. Player views derive their image URLs from the current avatar
options rather than retaining stale URLs per player.

## LAN access

The API includes a built-in mDNS/DNS-SD responder (no Avahi or
systemd-resolved). It advertises `<MDNS_HOSTNAME>.<MDNS_DOMAIN>`, default
`lannexus.local`, so devices on the same network can reach the web client at
`http://lannexus.local:5173`. Configure `MDNS_HOSTNAME`, `MDNS_DOMAIN`, and
`MDNS_SERVICE_PORT` in `server/.env`, and set `MDNS_INTERFACE` when the host
has more than one LAN interface. Set `MDNS_ENABLED=false` to opt out.

Vite binds to `0.0.0.0` and its dev server allowlists the `.local` Host header
(`server.allowedHosts: ['.local']`), so the advertised name resolves in the
browser. Use the host's IP address in place of `localhost` in `APP_URL`,
`CORS_ORIGIN`, and the Discord redirect URI when serving a LAN.

The API also listens on UDP `50000` for the native client's `lannexus://get_ip` broadcast. It replies directly to the sender's IP and source port with JSON containing `protocol`, `port`, `serverName`, `version`, and `maintenance`. The native client binds an OS-assigned reply port rather than reserving `50001`. The advertised endpoint is HTTP on the API's configured `PORT`, not the Vite port or `APP_URL`; the client uses the reply's source IP to reach it. Older clients using `lanlauncher://get_ip` must be updated; that address is no longer accepted.

Allow inbound UDP `50000`, UDP `5353`, and TCP `80` (or your configured API
port) on the server's private/LAN firewall profile, and allow UDP replies for
the native client application. Both devices must be on a network that permits
LAN broadcasts and multicast. Set `UDP_DISCOVERY_ENABLED=false` to opt out of
UDP discovery; discovery failures are logged without stopping the HTTP API.

Docker multicast does not cross the default bridge network. Run the app with
`network_mode: host` or a macvlan network, or set `MDNS_INTERFACE`; the
responder logs a warning when it selects a container bridge interface. On
macOS, `mDNSResponder` may already own UDP `5353` and prevent binding.

## Blockly MCP

The main API optionally provides a Streamable HTTP MCP endpoint at
`/api/v1/mcp/blockly` (or under the configured `API_PREFIX`). It is disabled
unless `MCP_BLOCKLY_TOKEN` is configured in `server/.env`. Use a unique,
cryptographically random token of at least 32 characters and restart the API.
Requests use `Authorization: Bearer <token>`; browser-origin requests are denied.
There is no OAuth login, per-user identity, or per-tool authorization.

The token grants authority to modify saved game-client and dedicated-server
scripts. Those scripts can run with the permissions of the desktop user or agent
account. Keep the token secret, approve tool calls carefully, rotate it by
changing the environment value and restarting, and restrict access at the
firewall. For remote use, terminate HTTPS at a trusted reverse proxy and prevent
direct network access to the API's unencrypted HTTP listener. The application
does not enforce TLS itself. Do not send the token over untrusted HTTP or place it
in a shared configuration file.

The MCP tools are `list_script_targets`, `list_block_types`,
`get_blockly_script`, and `update_blockly_script`. Read a script first and pass
its revision when updating; a changed script, relevant hook or server config context causes a
conflict. Updates generate JavaScript from the supplied Blockly workspace using
the same generator as the web editor and save both together. Open unsaved web
forms are not merged and may later overwrite changes; coordinate edits before
saving. Reviewing generated code is still important, and game-client runtime
compatibility depends on the external client.

Use `kind: "game"` with `operation: "prePlay"` for Before Launch or `"join"` for
Join; both are rejected for servers. `list_block_types` accepts optional operation
context. Both operations reject Get or Start Server even nested, shadow or
disabled; this does not sandbox raw administrator JavaScript or change Play
acquisition. Play/Join generation receives hook variable context, and revisions
include hook source/workspace so hook changes invalidate stale launch edits.
Reads return raw source; updates atomically save generated raw source and workspace
without regenerating other operations.

For source deployments, install both server and client dependencies before
using Blockly MCP; the standalone build bundles the Blockly compiler. The
editor-managed [.vscode/mcp.json](.vscode/mcp.json) reads `LANNEXUS_MCP_URL`
and `LANNEXUS_MCP_TOKEN` from the VS Code process environment. Set the URL to
the HTTPS endpoint and the token to the same secret before starting VS Code.
For the Copilot harness, configure a native MCP server in Copilot's user
configuration with `type: "http"`, your HTTPS URL, and an `Authorization`
header referencing an environment variable; see the
[VS Code MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).
Do not commit the token. The editor-managed configuration is not the native
Copilot configuration and may require forwarding support.

## Scripts

`server/package.json`:

| Command | Purpose |
|---|---|
| `bun run dev` | Restart the dev server on changes (auto-migrates on start) |
| `bun run start` | Run without hot reload |
| `bun run db:generate` | Generate migration SQL |
| `bun run db:migrate` | Apply pending migrations |
| `bun run typecheck` | `tsc --noEmit` |
| `bun test` | Run tests |

`repo/package.json`: `bun run dev`, `bun run start`, `bun run scan`, `bun run typecheck`, `bun test`.

`agent/package.json`: `bun run dev`, `bun run start`, `bun run typecheck`, `bun test`.

`client/package.json`: standard Vite scripts (`npm run dev`, `npm run build`, `npm run preview`).
