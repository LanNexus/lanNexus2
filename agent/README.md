# lanNexus2 Agent

The agent is the counterpart to the central lanNexus2 server. It runs on a host
that can host game servers, registers itself with the central server, opens a
WebSocket to stream logs and host information, and serves a small HTTP API that
the central server calls for game-server lifecycle triggers.

This first phase is connectivity only: lifecycle jobs are accepted and stored
locally, not executed.

## Requirements

- Bun 1.x

## Quick start

```bash
bun install
cp .env.example .env   # optional
bun run dev -- --server http://localhost:3000
```

The agent registers with the server, stores the issued token in
`data/agent.json`, opens the WebSocket, and starts the HTTP API on port 3001.

## CLI

```bash
bun run src/index.ts -- --server http://localhost:3000
bun run src/index.ts --server http://192.168.1.10:3000 --name "Living Room PC"
```

Options may be written as `--key value` or `--key=value`:

| Option | Environment variable | Default | Description |
|---|---|---|---|
| `--server` | `AGENT_SERVER` | _(required)_ | Base URL of the central server. Adds `http://` and port `3000` when omitted. |
| `--port` | `AGENT_PORT` | `3001` | Port for the agent HTTP API. |
| `--name` | `AGENT_NAME` | machine hostname | Name registered with the server. |
| `--token` | `AGENT_TOKEN` | saved token | Bearer token from a previous run. |
| `--ip` | `AGENT_IP` | auto-detected LAN IPv4 | IP reported to the server. |
| `--interval` | `AGENT_INTERVAL` | `15000` | Heartbeat interval in milliseconds. |
| `--log-level` | `LOG_LEVEL` | `info` | Log level: `debug`, `info`, `warn`, or `error`. |
| `--data-dir` | `AGENT_DATA_DIR` | `<agent>/data` | Directory for state, jobs, and logs. |

## Protocol

### Registration

`POST {serverUrl}/api/v1/agents/register` with JSON
`{ name, os, hostname, ip, apiPort, version }` and an
`Authorization: Bearer <token>` header when a token is already known. The
response is `{ agent: { id, ... }, token }`. A `409` means an agent with the
same name already exists.

### Agent WebSocket

`ws(s)://<server host:port>/ws/agent` with an
`Authorization: Bearer <token>` header. Close code `4001` means the token is
invalid; the agent clears the saved token, re-registers, and reconnects.

Agent to server messages are JSON `{ type, payload }`:

| Type | Payload |
|---|---|
| `agent:hello` | `{ name, os, hostname, version, ip, apiPort }` |
| `agent:info` | `{ name, os, hostname, version, ip, apiPort }` |
| `agent:log` | `{ level, message, timestamp }` |
| `agent:heartbeat` | `{}` |

Server to agent:

| Type | Payload |
|---|---|
| `agent:hello` | `{ agentId }` |

The socket reconnects with exponential backoff from 1 second up to 30 seconds.
Messages produced while disconnected are queued, up to 500, dropping the oldest.

### Agent HTTP API

No authentication; trusted LAN only.

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | `{ status, name, version, agentId, uptime }` |
| `POST` | `/game-servers/:id/install` | Accept an install job. |
| `POST` | `/game-servers/:id/uninstall` | Accept an uninstall job. |
| `POST` | `/game-servers/:id/start` | Accept a start job. |
| `POST` | `/game-servers/:id/stop` | Accept a stop job. |

Lifecycle endpoints validate that the body is a JSON object, append a
`pending` job to `data/jobs.jsonl`, and return `202` with
`{ accepted: true, jobId }`. An install for a game server already recorded in
`data/installed.json` returns `400` with a body containing `already installed`.
Unknown routes return `404`.

## Data files

All data lives under `data/` (override with `--data-dir`):

```
data/agent.json       registration state (server URL, token, agent id, name)
data/jobs.jsonl       accepted lifecycle jobs, one JSON object per line
data/installed.json   game server ids recorded as installed locally
data/logs/agent.log   plain-text log file
```

`data/agent.json` is written with mode `0600` and its directory with `0700`.
State and jobs are only written locally; deleting `data/` forces a fresh
registration on the next start.

## Scripts

| Command | Purpose |
|---|---|
| `bun run dev` | Hot-reload dev server |
| `bun run start` | Run without hot reload |
| `bun run typecheck` | `tsc --noEmit` |
| `bun test` | Run tests with bun test |
