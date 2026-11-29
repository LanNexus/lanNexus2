# Game Run Scripts

Current lanNexus2 separates game/client scripts from dedicated-server scripts.
The lifecycle sections below retain historical `agent_games` terminology only;
current servers use `servers` and never inherit game/client scripts. See
[agent/LIFECYCLE.md](agent/LIFECYCLE.md) for current agent payloads and execution.

## Join Server (Current)

The game editor adds **Join Server** immediately after **Play**, saving nullable
`games.join`/`join_blockly` as API `join`/`joinBlockly`, independently of Play.
Dedicated-server editors retain five operations; there is no agent Join command.
Create omission and older manifests default both fields to null. PATCH omission
preserves each field; explicit null clears it. Clear the pair with
`{ "join": null, "joinBlockly": null }`. API/WebSocket/export/repo round trips
preserve both. Normal API startup applies the included migration; do not migrate
the live database for documentation verification.

1. Browse authenticated `GET /api/v1/games/:id/servers`, with optional `page`,
	`perPage` (max 100), `search`, `status`, then let the player select a server.
	The `{ items, meta }` list includes all statuses unless filtered, with nullable
	endpoint/player fields; `canAttemptJoin` is eligibility, not verified health.
2. Immediately before launch, call authenticated
	`GET /api/v1/games/:id/servers/:serverId/connection` without query parameters.
	Require success, matching game/server IDs, valid IP and integer port (1-65535).
3. Bind **bare lexical variables** `gameServerIp` (string) and `gameServerPort`
	(number) in a fresh invocation scope before executing saved `game.join`.
	Keep existing executable/player/install-path context and runtime helpers;
	properties on a runtime object alone do not satisfy these generators.
4. Execute the administrator's existing Run block and configured arguments.
	Discard the scope on failure or selection change. Missing/empty Join or failed
	health prevents launch, never falling back to Play or waiting for `server:ready`.

Illustrative game-specific Run arguments (not universal game flags):

```js
await run(executable, { "--host": gameServerIp, "--port": gameServerPort });
```

The client injects the checked response's IP/launch port before this code; no new
lookup occurs inside Run and no endpoint values are embedded in saved scripts.
`game_server_ip`/`game_server_port` emit the bare variables. Legacy
`game_server_address` still concatenates IP + ':' + port without IPv6 brackets;
use separate arguments or canonical formatting for IPv6-sensitive games.

Join runtime must not provide `getOrStartServer`. The operation-aware toolbox
omits `get_or_start_server`; UI/API/headless validation rejects it even nested,
shadow or disabled. Raw admin JavaScript is trusted, not statically sandboxed.
Existing Play acquisition remains unchanged. MCP read/update uses `kind: "game"`,
`operation: "join"`, with normal revision checks and atomic workspace/code saves;
server Join is rejected. `list_block_types` accepts optional Join context.
Native selection UI and Join execution are outside this repository, not implemented
or verified here.

### Fresh Health Requirement

Both endpoints enforce game visibility and `Cache-Control: no-store`; desktop
sessions only see Published games, including admin desktops. Neither browsing nor
checking installs/starts/stops, writes readiness state or broadcasts ready events.
Browsing does no GameDig fanout. Connection requires saved running status, online
assigned agent, valid stored launch port and supported resolved GameDig type/query
port. Missing type fails closed, with no `game.type` fallback.

The probe targets only saved agent IP/query port, bypasses positive cache, uses a
1-second socket timeout, 2.5-second attempt timeout and zero retries, then rechecks
assignment/status/PID/IP/visibility/resolved configuration. The flat result is
`{ gameId, serverId, ipAddress, serverPort, connect, currentPlayers, maxPlayers,
queriedAt, verified: true }`: queried counts, ISO timestamp and saved launch
endpoint with canonical IPv6 brackets, never GameDig's returned connect address.
Reachability is not process identity, available capacity or ongoing health.

Connection checks allow 60/session/60 seconds (`429` with `Retry-After`). Four
process-local probes, one per server, are admitted without a queue; busy admission
or the 10,000-session limiter cap returns `503`/`Retry-After: 1`. Other failures:
`400` invalid/unsupported/policy-blocked config, `404` hidden/missing/mismatched
target, `409` not-running/offline/changed, `502` failed health query. Failure means
no launch; respect `Retry-After` on a later check, not an automatic acquisition loop.

SSRF defaults to `GAMEDIG_SSRF_DENY_PRIVATE=true`. Trusted-LAN operators must
explicitly set it to `false` in `server/.env` and restart; no automatic private
address bypass exists. See [AGENTS.md](AGENTS.md#selected-server-join) and
[client/src/api/servers.ts](client/src/api/servers.ts) for exact contracts.

## Historical Lifecycle Reference

---

## Game Install Script

Stored per-instance in `agent_games.install_script` (falls back to `games.install`). Executed by the Agent to set up a game server on a host machine.

**Typical flow:**
1. Download the game archive from the provided URL to a temp path
2. Extract the archive to the server directory (e.g., `/opt/game-servers/{game_server_id}/`)
3. Write config files from `server_config` JSON
4. Run any setup commands (chmod, dependency install, etc.)

**Input variables provided by Central Server:**
| Variable | Description |
|----------|-------------|
| `game_server_id` | Instance ID |
| `archive` | URL/path to the game archive |
| `archive_checksum` | SHA-256 checksum |
| `gamedig_type` | GameDig protocol type |
| `server_port` | Game connection port |
| `query_port` | Query/health port |
| `executable` | Binary name |
| `server_config` | JSON key-value config |

---

## Game Uninstall Script

Stored per-instance in `agent_games.uninstall_script` (falls back to `games.uninstall`). Executed by the Agent to remove a game server.

**Typical flow:**
1. Stop the game server if it's running (kill PID or run stop script)
2. Delete the server directory and all game files
3. Clean up any auxiliary resources (systemd services, cron jobs, etc.)

**Input variables provided by Central Server:**
| Variable | Description |
|----------|-------------|
| `game_server_id` | Instance ID |
| `gamedig_type` | GameDig protocol type |
| `executable` | Binary name |
| `pid` | Process ID (if running) |

---

## Game Start (Play) Script

Stored per-instance in `agent_games.play_script` (falls back to `games.play`). Launches the game server process.

**Typical flow:**
1. Change to the server directory
2. Launch the executable with configured port, max players, and config flags
3. Return the PID so the Central Server can track it

**Input variables:** Same as install + `max_players`, `play_script`, `play_blockly`.

---

## Game Stop Script

Stored per-instance in `agent_games.stop_script` (falls back to `games.stop`). Stops a running game server.

**Typical flow:**
1. If `pid` is provided — send SIGTERM and wait for exit
2. If no `pid` — kill by executable name (`pkill -f`)
3. Confirm process has exited

**Input variables:** `game_server_id`, `pid`, `executable`, `gamedig_type`, `query_port`.

---

## Script Storage Pattern

Scripts are stored as JavaScript strings in the database. Each operation has two columns per level:

| Operation | Game default column | Instance override column |
|-----------|-------------------|------------------------|
| Install | `games.install` | `agent_games.install_script` |
| Uninstall | `games.uninstall` | `agent_games.uninstall_script` |
| Start/Play | `games.play` | `agent_games.play_script` |
| Stop | `games.stop` | `agent_games.stop_script` |
| Query | `games.query` | `agent_games.query_script` |

A corresponding `*_blockly` column stores the original Blockly workspace JSON for visual editing.

Resolution is: **instance script** → **game default** → **null** (no script).
