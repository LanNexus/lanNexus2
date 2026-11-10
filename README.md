# lanNexus2

A LAN game launcher: a central hub that organizes games, manages players, runs the event, and manages dedicated game servers across agents. The project is made up of the following services:

| Service | Directory | Stack | Default URL |
|---|---|---|---|
| **API** | `server/` | Bun + Express + Drizzle ORM + SQLite | `http://localhost:3000` |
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

The server listens on `http://localhost:3000`. On first start it creates the SQLite database at `server/data/lannexus2.db` and applies migrations automatically — no separate setup step.

**2. Web client** (`client/`)

```bash
cd client
npm install
npm run dev
```

Vite serves the app on `http://localhost:5173` and proxies `/api`, `/uploads`, and `/ws` to the API on `http://localhost:3000`. Open `http://localhost:5173` in a browser.

**3. Game repo** (`repo/`, optional)

```bash
cd repo
bun install
bun run dev
```

Serves the repo API on `http://localhost:4000` under `/games` and `/servers`. If the database is empty on first run, it automatically scans `REPO_ZIPS_DIR` and `REPO_SERVER_ZIPS_DIR` so archives already on disk are indexed immediately. Set `REPO_AUTH_TOKEN` in `repo/.env` to require a bearer token on write endpoints; reads stay public. Admins can upload local games and servers to a registered repository and remove them from the client's repository pages. See `repo/README.md` for details.

**4. Agent** (`agent/`, optional, run on each game host)

```bash
cd agent
bun install
bun run dev -- --server http://localhost:3000 --name "Living Room PC"
```

The agent registers itself with the API, streams logs and host info over a WebSocket, and serves the lifecycle HTTP API the central server calls for game-server installs and start/stop triggers. `--server` accepts a bare IP (port 3000 is assumed) or a full URL. See `agent/README.md` for details.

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
| `PORT` | `3000` | API port |
| `API_PREFIX` | `/api/v1` | API route prefix |
| `DATABASE_PATH` | `./data/lannexus2.db` | SQLite file path (relative to `server/`) |
| `APP_URL` | `http://localhost:5173` | Canonical public URL; `FRONTEND_URL`, `CORS_ORIGIN`, and `DISCORD_REDIRECT_URI` are derived from it when left blank |
| `CORS_ORIGIN` | _(derived from `APP_URL`)_ | Allowed CORS origin |
| `LOG_LEVEL` | `debug` | Server log level |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `DISCORD_REDIRECT_URI` | — | Discord OAuth login; optional and disabled when unset |

See `AGENTS.md` for the full architecture reference.

## LAN access

There is no mDNS/Avahi responder. Vite binds to `0.0.0.0`, so devices on the same network can reach the web client at `http://<host-ip>:5173`. Use the host's IP address in place of `localhost` in `APP_URL`, `CORS_ORIGIN`, and the Discord redirect URI when serving a LAN.

## Scripts

`server/package.json`:

| Command | Purpose |
|---|---|
| `bun run dev` | Hot-reload dev server (auto-migrates on start) |
| `bun run start` | Run without hot reload |
| `bun run db:generate` | Generate migration SQL |
| `bun run db:migrate` | Apply pending migrations |
| `bun run typecheck` | `tsc --noEmit` |
| `bun test` | Run tests |

`repo/package.json`: `bun run dev`, `bun run start`, `bun run scan`, `bun run typecheck`, `bun test`.

`agent/package.json`: `bun run dev`, `bun run start`, `bun run typecheck`, `bun test`.

`client/package.json`: standard Vite scripts (`npm run dev`, `npm run build`, `npm run preview`).
