# Environment setup

This project has three services, but only the API and game-repo service read
environment variables. Each service loads its own `.env` file from its
directory; do not put secrets in the client or commit `.env` files.

## Create local environment files

From the repository root in PowerShell:

```powershell
Copy-Item server\.env.example server\.env
Copy-Item repo\.env.example repo\.env
```

Edit each file with the settings you need. Both files are ignored by Git.
There is no client `.env` file: Vite's API and upload proxies are configured in
`client/vite.config.ts` and target `http://localhost:3000`.

The API and repo services start with their defaults, so no variables are
required for a local development setup. The template files are convenient
starting points; the tables below describe all currently supported settings.

## API service (`server/.env`)

### Common settings

| Variable | Default when unset | Description |
|---|---|---|
| `NODE_ENV` | `development` | One of `development`, `staging`, `production`, or `test`. |
| `PORT` | `3000` | API HTTP port. |
| `API_PREFIX` | `/api/v1` | Prefix used for API routes. |
| `SERVER_NAME` | `LAN Nexus Server` | Name advertised to native clients and shown in desktop sign-in. |
| `UDP_DISCOVERY_ENABLED` | `true` | Enables the native-client UDP discovery responder on port `50000`. |
| `MDNS_ENABLED` | `true` | Enables the built-in mDNS/DNS-SD responder that advertises `<MDNS_HOSTNAME>.<MDNS_DOMAIN>` (default `lannexus.local`). |
| `MDNS_HOSTNAME` | `lannexus` | Single DNS label for the advertised host name. |
| `MDNS_DOMAIN` | `local` | Dotted DNS domain. Non-`local` values log a warning because OS mDNS resolvers only resolve `.local`. |
| `MDNS_INTERFACE` | unset | Optional interface name or IPv4 address override. Invalid values warn and fall back to auto-selection. |
| `MDNS_SERVICE_NAME` | `lanNexus2` | DNS-SD instance name; must not start or end with a dot or contain empty labels. |
| `MDNS_SERVICE_PORT` | `5173` | SRV port advertised to clients. Set this to `PORT` when the API serves the built client. |
| `DATABASE_PATH` | `./data/lannexus2.db` | SQLite database path. Relative paths resolve from `server/`; `:memory:` uses an in-memory database. |
| `LOG_LEVEL` | `info` | One of `debug`, `info`, `warn`, or `error`. The checked-in server template sets this to `debug`. |

### mDNS/DNS-SD responder

When `MDNS_ENABLED` is `true` (the default), the API advertises
`<MDNS_HOSTNAME>.<MDNS_DOMAIN>` (default `lannexus.local`) on the LAN using a
pure-Bun `node:dgram` responder. No Avahi, systemd-resolved, separate service,
or container is required. It binds UDP `0.0.0.0:5353`, joins multicast
`224.0.0.251` on the selected physical LAN interface (a VPN/tunnel default
route is deprioritized), answers A/PTR/SRV/TXT queries only for its own names,
sends three startup announcements with TTL 120, applies known-answer
suppression and per-source plus global rate limits, and caps answered questions
and response size. An optional `_http._tcp` DNS-SD record is published for
discoverability. The responder is IPv4-only (no AAAA) and does not listen on
TCP `5353`. Failures such as no suitable interface, a bind error, or
unsupported multicast are logged and the HTTP API keeps running.

Allow inbound UDP `5353` on the server's private/LAN firewall profile.

Docker multicast does not cross the default bridge network. Run the app with
`network_mode: host` or a macvlan network, or set `MDNS_INTERFACE`. The
responder logs a warning when it selects a container bridge interface. The
project currently runs as plain processes, so no compose file is provided.

On macOS, `mDNSResponder` may already own UDP `5353` and prevent binding.

Two instances with the same `MDNS_HOSTNAME` both answer; there is no full
RFC 6762 probe/announce state machine. Passive conflict detection logs a
warning, so give each server a unique `MDNS_HOSTNAME`.

Set `MDNS_SERVICE_PORT` to the port clients should connect to: `5173` for the
Vite dev server, or the API `PORT` (default `3000`) when the packaged build
serves the client from the API. `MDNS_ENABLED=false` disables the responder.

### Web URLs and CORS

| Variable | Default when unset | Description |
|---|---|---|
| `APP_URL` | `http://localhost:5173` | Canonical URL of the web client. Used to derive the frontend URL, default CORS origin, and Discord callback URL. |
| `FRONTEND_URL` | `APP_URL` | Frontend destination for OAuth redirects. Set explicitly when it differs from `APP_URL`. |
| `CORS_ORIGIN` | `APP_URL` if `APP_URL` is set; otherwise `*` | Browser origin allowed to call the API. For a cross-origin deployment, set this to the exact web-client origin. |

When using another device on a LAN, set `APP_URL` to the hostname or IP address
that device uses to open the web client, for example
`http://192.168.1.20:5173`. If the web client and API use different public
origins, set `CORS_ORIGIN` and `FRONTEND_URL` explicitly.

### Discord sign-in

| Variable | Default when unset | Description |
|---|---|---|
| `DISCORD_CLIENT_ID` | unset | Application ID from the Discord Developer Portal. |
| `DISCORD_CLIENT_SECRET` | unset | Application secret. Keep it private. |
| `DISCORD_REDIRECT_URI` | Derived from `APP_URL`, using port `3000` and path `/api/v1/auth/discord/callback` | Must exactly match a redirect URL registered for the Discord application. Set it explicitly if the API port or `API_PREFIX` differs from the defaults. |

Discord sign-in is enabled when the client ID and secret are configured. Register
the exact callback URL in Discord's OAuth2 settings. The callback must resolve
to this API and be reachable by the browser completing the sign-in. For example,
for a LAN server at `192.168.1.20` using the default API port and prefix:

```dotenv
DISCORD_REDIRECT_URI=http://192.168.1.20:3000/api/v1/auth/discord/callback
```

Register that exact URL with Discord as well. Use a stable LAN DNS name or IP
for a LAN setup and HTTPS for production. `localhost` is suitable only when the
browser completing OAuth runs on the same machine as the API. Desktop sign-in
can connect to the server through a different alias (such as its discovered LAN
IP) because its OAuth state is kept by the API rather than in a hostname-scoped
browser cookie. Regular web sign-in still needs to start and finish on the same
hostname so its browser state cookie is sent to the callback. The callback
defaults to port `3000` and path `/api/v1/auth/discord/callback` even if `PORT`
or `API_PREFIX` is changed, so override it when either differs.

### Optional game metadata providers

| Variable | Default when unset | Description |
|---|---|---|
| `STEAMGRIDDB_API_KEY` | unset | Enables SteamGridDB game artwork lookup. |
| `RAWG_API_KEY` | unset | Enables RAWG game metadata lookup. |
| `IGDB_CLIENT_ID` | unset | IGDB/Twitch application client ID. |
| `IGDB_CLIENT_SECRET` | unset | Matching IGDB/Twitch application secret. Both IGDB values are needed. |
| `IGDB_HTTP_TIMEOUT_MS` | `15000` | Timeout for IGDB HTTP requests, in milliseconds. |
| `DICEBEAR_LOGO_URL` | unset | Optional image URL used as the DiceBear avatar shirt graphic. |

These integrations are optional; leave their values unset if they are not
needed. When the API serves the web client, its Content Security Policy permits
IGDB artwork from `https://images.igdb.com`, SteamGridDB artwork from
`https://cdn2.steamgriddb.com`, and Steam Store artwork from
`https://shared.akamai.steamstatic.com`.

### Remote-repo imports and game-server queries

| Variable | Default when unset | Description |
|---|---|---|
| `REPO_HTTP_TIMEOUT_MS` | `15000` | Timeout for remote-repo list, detail, image, and health requests, in milliseconds. |
| `REPO_IMPORT_TIMEOUT_MS` | `21600000` | Remote import deadline, including download and extraction (6 hours). |
| `REPO_IMPORT_MAX_BYTES` | `68719476736` | Maximum downloaded outer export ZIP size (64 GiB). |
| `REPO_IMPORT_MAX_ENTRY_BYTES` | `68719476736` | Maximum decompressed size of one selected archive entry (64 GiB); nested server archives also obey `ARCHIVE_UPLOAD_MAX_BYTES`. |
| `REPO_IMPORT_MAX_TOTAL_BYTES` | `68719476736` | Maximum combined decompressed size of selected entries (64 GiB). |
| `REPO_IMPORT_MAX_ENTRIES` | `1000` | Maximum scanned ZIP records, including skipped entries and directories. |
| `REPO_SSRF_DENY_PRIVATE` | `false` | When `true`, remote-repo requests reject hosts resolving to private or reserved addresses. This can prevent imports from trusted repos hosted on a private LAN. |
| `GAMEDIG_TIMEOUT_MS` | `15000` | Timeout for game-server status queries, in milliseconds. |
| `GAMEDIG_CACHE_TTL_MS` | `10000` | Cache lifetime for game-server status results, in milliseconds. |

The remote-repo settings are optional and can be omitted to use the defaults.

## Standalone game-repo service (`repo/.env`)

Transfer defaults are independent of the main app: `REPO_MAX_UPLOAD_BYTES` is
64 GiB, `REPO_TRANSFER_TIMEOUT_MS` is six hours, and selected-entry extraction
remains limited to 512 MiB per entry and 2 GiB per pass. See the
[repo configuration table](repo/README.md#configuration) for exact byte values
and all transfer settings. Nested installation archives are not decompressed.

| Variable | Default when unset | Description |
|---|---|---|
| `PORT` | `4000` | Repo HTTP port. |
| `REPO_DB_PATH` | `./data/repo.db` | SQLite database file. |
| `REPO_ZIPS_DIR` | `./zips` | Stored game export archives. |
| `REPO_IMAGES_DIR` | `./images` | Extracted game images and uploaded icons. |
| `REPO_TMP_DIR` | `./tmp` | Temporary upload and ingest files. |
| `APP_URL` | `http://localhost:5173` | Frontend URL used to derive the public repo URL. |
| `REPO_PUBLIC_URL` | `APP_URL` host with port `4000` | Public base URL included in image and download URLs. Set explicitly if the service has a different public address or port. |
| `REPO_CORS_ORIGIN` | unset (CORS disabled) | Exact browser origin allowed to call the repo API. Set this only when browser JavaScript needs cross-origin access. |
| `LOG_LEVEL` | `info` | One of `debug`, `info`, `warn`, or `error`. |
| `NODE_ENV` | `development` | One of `development`, `test`, or `production`. |

Relative storage paths resolve from `repo/`, regardless of the current
directory. The repo service has no authentication and is intended for trusted
LAN use; do not expose it directly to the public internet.

## Start the services

Use separate PowerShell terminals. Start the API and web client for the main
application; the standalone repo service is optional.

```powershell
Set-Location server
bun install
bun run dev
```

```powershell
Set-Location client
npm install
npm run dev
```

```powershell
Set-Location repo
bun install
bun run dev
```

The API creates its SQLite database and applies migrations on startup. See the
root [README](./README.md) for LAN access, firewall, and Discord callback
guidance.
