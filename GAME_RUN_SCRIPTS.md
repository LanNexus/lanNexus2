# Game Run Scripts

Scripts that manage the game server lifecycle: start, stop, install, and uninstall.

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
