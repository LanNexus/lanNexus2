# lanNexus2 Agent

Runs on a game-server host, registers with the central server, executes authenticated
install/start/stop/uninstall commands, and forwards host information and logs.

## Requirements and trust

- Native Linux or Windows. The standalone executable includes Bun; running
  from source or building the executable requires Bun 1.x. Windows smoke coverage
  does not establish compatibility with deployed game servers or reliable descendant cleanup.
- Linux requires `/bin/sh` for shell commands; Windows uses `cmd.exe`. Install
  any executables and game-server dependencies required by your scripts.
  Built-in ZIP extraction does not require system `unzip`.
- Run as a dedicated, unprivileged OS account. Administrator-supplied JavaScript
  is trusted code, **not sandboxed**, and has that account's permissions.

## Quick start

Run `./lannexus-agent` on Linux or `.\lannexus-agent.exe` on Windows. For example:

```bash
./lannexus-agent --server https://lannexus.example.com --name "Game Host"
```

To build locally, run `bun install --frozen-lockfile` and `bun run build` from
`agent/`. The native executable is written to `dist/`.

To run directly from source, use `agent/`:

```bash
bun install
cp .env.example .env   # optional
bun run start -- --server https://lannexus.example.com --name "Game Host"
```

Use a trusted HTTPS endpoint that serves the API, `/ws/agent`, and uploads.
HTTPS/WSS enables command execution by default. HTTP still supports registration
and logging but does not advertise execution capability unless explicitly enabled.

For a **trusted LAN only**, download the `agent-lan` asset for your OS from the
[GitHub releases](https://github.com/LanNexus/lanNexus2/releases), or add
`--allow-insecure-execution` to the standard executable's startup command.
When switching builds, stop the old process and keep its controller URL and
data directory so the existing agent assignment still applies.

In GitHub Actions, choose the artifact named `lannexus-agent-lan-<runner>`
for your OS. To keep using the standard executable without passing a flag
on every launch, place a `.env` file beside it containing
`AGENT_ALLOW_INSECURE_EXECUTION=true` and restart it.

To opt in when running from source:

```bash
bun run start -- --allow-insecure-execution
```

To build a standalone executable that enables HTTP/WS execution without a
startup flag, run `bun run build:lan` from `agent/`. It writes
`dist/lannexus-agent-lan` on Linux or `dist/lannexus-agent-lan.exe` on Windows.
Build on the target OS and run it with the same controller and data directory
as the existing agent. `--allow-insecure-execution=false` or
`AGENT_ALLOW_INSECURE_EXECUTION=false` restores the HTTPS requirement.

With no `--server` or `AGENT_SERVER`, the agent uses its saved controller URL.
On first start with no saved controller, it broadcasts on IPv4 UDP port 50000
and uses the HTTP address of the single available controller that replies.
If no controller replies, it also checks the local machine on the same UDP port.
Discovery replies are unauthenticated. If none or multiple reply, or the
controller address changes later, set `--server` or `AGENT_SERVER`.

HTTP exposes bearer tokens, commands, downloads, and logs to network
interception or modification. Use an explicit HTTPS URL on untrusted networks.

The agent saves its token in `data/agent.json`, connects to the controller's
WebSocket, and exposes health on port 3001. Reuse the data directory on restart;
run only one agent per data directory. `bun run dev` enables hot reload, which
can interrupt running servers; use `start` for persistent hosts.

### Native Windows setup

Use the native Windows agent, not WSL, for Windows game-server executables.
When running from source, use native Windows Bun and run from `agent/` in PowerShell:

```powershell
bun install
Copy-Item .env.example .env # optional
bun run start -- --server https://lannexus.example.com --name "Windows Game Host"
```

No native compiler or helper build is required. Lifecycle workers and command
shells run under Bun. Windows process-tree cleanup uses `taskkill /T /F` on the
agent-owned worker; unlike a Job Object, this is not kernel-enforced ownership,
and detached descendants may escape cleanup. Worker exit and stopped reports do
not establish descendant cleanup; restart recovery can report stopped without
checking surviving processes. See [platform behavior](LIFECYCLE.md#platform-behavior).
Run under a dedicated
non-administrator account. The agent restricts its private data directory with
Windows ACLs; POSIX `0600` modes do not establish equivalent Windows access
restrictions. Each data directory is secured once per process: existing contents
are reset in a single recursive ACL command to inherit from the private root,
and new files and directories inherit those restrictions. Logger, journal, and
identity saves reuse that initialization rather than reapplying permissions to
every installed game file. Replacing the data directory requires initialization
again.

Review each saved server script and archive for its target OS. Linux commands
such as `chmod`, Linux binaries, and POSIX shell syntax are not converted to
Windows equivalents. `run` launches through `cmd.exe` on Windows, preserving
literal key/value arguments and using the install folder as its working directory;
Linux launches native programs directly and routes `.exe` files through
[`umu-run`](LIFECYCLE.md#platform-behavior). Use `runCommand` to pass shell syntax or
`.bat`/`.cmd` files to `cmd.exe`. Command output is captured
in agent logs; `consoleWindow: true` is unsupported. There is no UAC elevation
or registry-helper support. See [platform behavior](LIFECYCLE.md#platform-behavior).

Before relying on a Windows deployment, verify install/start/stop/uninstall with
the actual native server, including paths containing spaces, child-process
cleanup, agent interruption, and restart reconciliation. Verify that unrelated
processes survive stop and that no owned server remains after agent termination.
The Bun smoke tests do not establish deployment-specific compatibility or strict
process-tree containment.

## Configuration

Options accept `--key value` or `--key=value`. CLI values override environment
variables. The standalone agent reads `.env` beside the executable for values
not set in its environment. Source runs use Bun's normal `.env` loading.

| Option | Environment variable | Default | Description |
|---|---|---|---|
| `--server` | `AGENT_SERVER` | saved URL or UDP discovery | Controller base URL. Bare addresses use HTTP port 80; HTTPS defaults to 443. Include the port for a nonstandard listener. |
| `--allow-insecure-execution` | `AGENT_ALLOW_INSECURE_EXECUTION` | `false` (`true` in `build:lan`) | Allow commands over HTTP/WS on a trusted LAN. Bare flag means true; explicit values must be `true` or `false`. |
| `--steamcmd-path` | `AGENT_STEAMCMD_PATH` | unset | Absolute path to the locally installed SteamCMD executable; required for Steam installs. Windows requires an `.exe`. |
| `--port` | `AGENT_PORT` | `3001` | Local HTTP health port. |
| `--name` | `AGENT_NAME` | hostname | Registered host name. |
| `--token` | `AGENT_TOKEN` | saved token | Existing agent bearer token. Requires a configured or saved controller URL. |
| `--ip` | `AGENT_IP` | detected LAN IPv4 | Address reported to the controller. |
| `--interval` | `AGENT_INTERVAL` | `15000` | Heartbeat interval in milliseconds. |
| `--log-level` | `LOG_LEVEL` | `info` | Local console/file minimum: `debug`, `info`, `warn`, `error`. Remote forwarding includes all levels. |
| `--data-dir` | `AGENT_DATA_DIR` | `<agent>/data` | State directory; relative paths resolve against the source package or executable directory. |

For Steam installs, an administrator must install SteamCMD and its OS dependencies
separately and make the executable accessible to the agent account. For example,
pass `--steamcmd-path /opt/steamcmd/steamcmd.sh` on Linux or
`--steamcmd-path 'C:\SteamCMD\steamcmd.exe'` on Windows. The agent does not
download or provision SteamCMD, accept Steam credentials, or enable authenticated
installs. Only titles available through anonymous SteamCMD login are supported.
SteamCMD receives the sanitized worker environment and must work under the
unprivileged agent account; check its runtime dependencies and writable locations.
See [Steam installation behavior](LIFECYCLE.md#script-selection-and-operation-defaults).

## Commands and HTTP health

Registration uses `POST /api/v1/agents/register`. The agent authenticates its
`/ws/agent` connection and status reports with `Authorization: Bearer <token>`.
An acknowledged server hello and advertised `lifecycle:v1` capability are required
for commands. Each command has an ID, target agent/server, expiry, and operation.
Acceptance is acknowledged only after durable journal insertion; acceptance is
not completion. There is no HTTP fallback and historical `jobs.jsonl` is never run.

Expiry gates admission, not execution of already accepted queued work. The agent
supports eight managed/in-flight starts, two concurrent lifecycle scripts, and
per-server serialization. Queue/journal limits reject excess work, with capacity
reserved for cleanup. Status reports persist in a separate FIFO outbox and retry
across restarts without replaying scripts; permanent authorization/target failures
retire reports. See [LIFECYCLE.md](LIFECYCLE.md) for limits and recovery semantics.

The local HTTP listener binds `0.0.0.0` and has no authentication:

| Method | Path | Result |
|---|---|---|
| `GET` | `/health` | `{ status, name, version, agentId, uptime }`; uptime is seconds. |
| any | `/game-servers/:id/{install,uninstall,start,stop}` | `410`, code `GONE`; no job is queued or executed. |
| any | other paths | `404`, code `NOT_FOUND`. |

Restrict health-port access with the host firewall. Lifecycle traffic uses the
agent's outbound controller connection, not inbound port 3001.

See [LIFECYCLE.md](LIFECYCLE.md) for script helpers, operation defaults, download
restrictions, deadlines, and restart behavior.

Dedicated-server scripts and Blockly workspaces come only from the server record,
never the linked game's client scripts. Empty scripts use built-in defaults;
meaningful workspaces without generated JavaScript are rejected. Asset/metadata
fallbacks remain unchanged. See [script selection](LIFECYCLE.md#script-selection-and-operation-defaults)
for compatibility guidance.

With a configured GameDig type, a live process and PID remain `starting` until
the controller successfully queries the stored agent IP/query port with a fresh
probe. Only then can it advertise `running` / `server:ready` or return get-or-start
`200`. Timeout requests managed stop; `stopping` and the PID remain until agent
confirmation. Without GameDig, running means process-alive, not verified endpoint
health. Startup attempt deadlines persist in the controller database across API
restarts and PID/configuration changes. A pending check returns get-or-start
`202`; deferred revalidation without pending work returns `503` with
`Retry-After: 1`, requiring a retry rather than waiting for an unscheduled event.
See [readiness and LAN policy](LIFECYCLE.md#endpoint-readiness).

## Logs and persistence

Console and rotating `logs/agent.log` files use the configured local level.
Rotation keeps up to three files, approximately 5 MiB each. Remote forwarding
includes debug entries independently of that level, rendered context, and bounded
Error stacks. Do not log secrets: structured sensitive fields are redacted, but
free-text messages and script output are not automatically scrubbed.
Terminal escape/control sequences are removed except newline/tab; multiline
entries repeat timestamps/levels, and worker output repeats its job/stream label.

Remote logs are persisted before sending and deleted after the server acknowledges
database insertion. The controller-scoped SQLite outbox survives disconnects and
agent restarts. It retains at most **10,000 events / 16 MiB of serialized JSON**;
individual events are truncated to **9,000 JSON bytes**. Oldest events are evicted
when full, and persistence failures can lose events. Rate-limited local warnings
identify truncation, eviction, and persistence failure. **Logging is bounded, not
lossless.**

Delivery is paced at four events/second, including retries; unacknowledged events
become eligible for retry after 15 seconds. Server deduplication is bounded and
in-memory: a server restart or dedup eviction can produce duplicate log rows.
Controller retention keeps the newest 2,000 rows per agent and 20,000 globally,
ordered by receipt ID, not client timestamp. These are row limits, not a DB/WAL
byte quota. Shared ingestion is capped at 100 new logs/second, in addition to
the WebSocket per-agent 100/10-second limit; throttled events remain unacknowledged
for later retry. An acknowledgment confirms insertion, not indefinite retention.
Shutdown attempts a five-second remote drain, leaving retained unacknowledged
events on disk. Script stdout/stderr share a separate 1 MiB per-worker cap and
carry `[server=… job=… op=…]` plus stream context.

| Path under the data directory | Purpose |
|---|---|
| `agent.json` | Controller identity and raw bearer token (POSIX mode `0600`; protect with ACLs on Windows). |
| `authenticated-lifecycle.sqlite` | Bounded command journal, installed state, pending status reports, and retirement metadata. |
| `instances/` | Controller/agent/server-scoped installation trees. |
| `log-outbox-*.sqlite` | Controller-scoped unacknowledged log events. |
| `logs/agent.log` | Rotating local logs. |
| `jobs.jsonl`, `installed.json` | Legacy files; not used for execution or current installed state. |

Keep state private and back it up only while the agent is stopped. Deleting the
data directory also deletes installations and retained logs; it is not a routine
reconnection fix.

## Troubleshooting

- **Online but execution unavailable:** use HTTPS or deliberately enable the LAN
  opt-in, and run matching controller/agent versions with `lifecycle:v1` support.
- **Registration `409`:** reuse the original token/data directory or choose a
  different name. Close code `4001` clears an invalid saved token and re-registers.
- **Command timed out awaiting acknowledgment:** execution may already have begun;
  inspect status/logs before issuing another command. Do not assume it failed.
- **Script failure:** inspect the server/job/operation-prefixed logs. Missing
  generated JavaScript requires saving the script again; unsupported helpers,
  checksum mismatches, download restrictions, and nonzero process exits fail work.
- **Windows server requires a real console:** lifecycle launches capture output
  in agent logs and do not open a separate console window. `consoleWindow: true`
  fails explicitly; configure the server for redirected output or another
  supported launch mode. Use `runCommand` for shell commands and batch files.
- **Large archives:** downloads and ZIP/ZIP64 extraction stream instead of buffering
  entire archives. Limits are 15 GiB compressed, 15 GiB per extracted file, and
  30 GiB total extracted (including alias copies). There is no fixed entry-count
  cap, but ZIP metadata is limited to 16 MiB. Allow enough free disk for the package
  and installation. Downloads have a 30-minute budget; installs have 60 minutes.
  See [archive safety](LIFECYCLE.md#downloads-and-bounds).
- **OpenTTD launches a GUI instead of a dedicated server (server 20):** review
  the server's saved play script. `await run(executable, {});` supplies no
  dedicated-server argument. Save `await run(executable, { "-D": "" });` for
  foreground dedicated mode; do not add `-f` (background daemon mode). Check the
  configured GameDig type and query port against the actual server listener.
  Readiness checks cannot correct launch arguments, and no saved user script is
  automatically rewritten.
- **`XDG_RUNTIME_DIR` warning:** this alone does not prove that the managed
  process exited. Inspect exit logs and the actual query response. Forwarding
  desktop environment variables into the worker is not the dedicated-server
  fix; use the correct foreground server arguments instead.
- **Readiness blocked by a private/reserved address:** the controller defaults to
  `GAMEDIG_SSRF_DENY_PRIVATE=true`. An administrator may explicitly set it to
  `false` in `server/.env` for an approved trusted LAN and restart the controller;
  readiness never bypasses the policy automatically. This also relaxes the
  existing diagnostic-query policy. Check query port/listener and firewall too.
- **Stop tries to edit a missing `private.cfg` (server 20):** the inherited
  game/client stop script caused this failure. New commands no longer inherit it;
  leave the server stop script/workspace empty to use built-in process cleanup,
  or save an explicitly reviewed dedicated-server stop script. Do not create a
  dummy config file. Already accepted commands still contain their old payloads.
- **Restart:** interrupted work is not replayed and old PIDs are never adopted.
  Inspect failed/stopped status before explicitly requesting new work.
- **Capacity or journal rejection:** stop unused managed servers and check disk
  space, pending-report connectivity, and permissions. Do not delete the journal
  to bypass admission: it contains deduplication and recovery state.
- **Status lagging behind execution:** transient delivery errors retry with up to
  30-second backoff; HTTP 401 remains pending. HTTP 403/404, reassignment, or an
  identity replacement retires undeliverable reports. Inspect the local warnings.

The socket reconnects with exponential backoff from one to 30 seconds.

## Development

| Command | Purpose |
|---|---|
| `bun run dev` | Restart the agent on changes. |
| `bun run start` | Run without hot reload. |
| `bun run typecheck` | TypeScript checks. |
| `bun test` | Agent tests. |
