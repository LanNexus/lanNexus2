---
name: game-scripts-server
description: >
  LanNexus Blockly game-script system — complete server-side + runtime reference. Use this agent when
  reimplementing, porting, or copying the Blockly game/server/package script system: block catalogue,
  code generators, generated-script runtime contract, DB schema, controllers, API routes, agent HTTP
  protocol, Reverb events, export/import. Scope: resources/js/lib/blockly/, CodeEditor.vue,
  GameForm.vue, app/Models (Game, AgentGame, Package), app/Http/Controllers (Game, GameServer,
  Package, Api\*), routes, app/Jobs, app/Events.
tools:
  - read_file
  - grep_search
  - semantic_search
  - file_search
  - replace_string_in_file
  - multi_replace_string_in_file
  - get_errors
  - run_in_terminal
---

# LanNexus Game Scripts (Blockly) — Full System Reference

The sections below preserve a **historical ServerV2/Laravel porting reference**,
not current lanNexus2 architecture. [AGENTS.md](AGENTS.md) and
[agent/LIFECYCLE.md](agent/LIFECYCLE.md) take precedence: dedicated-server scripts
never inherit game scripts and lifecycle delivery uses authenticated WebSockets.

## Current Join Contract

- **Join Server** is game-only, immediately after Play, saving independent nullable
  `join`/`joinBlockly` (`games.join`/`join_blockly`). Create omission and older
  manifests default both to null; PATCH omission preserves each field, explicit
  null clears it. Clear both to remove Join; no Play copying/fallback. Game API,
  WebSocket, exports and repo imports preserve the pair. Normal API startup
  applies the migration; do not run a live migration to verify documentation.
- The external native client lists authenticated `GET /api/v1/games/:id/servers`,
  lets the player select, then calls `GET /api/v1/games/:id/servers/:serverId/connection`
  immediately before launch. Listing returns `{ items, meta }`, accepts `page`,
  `perPage` (max 100), `search`, `status`, and includes all statuses by default.
  Nullable endpoint/player fields are expected; `canAttemptJoin` is saved-state
  eligibility, not health or capacity. Connection accepts no query overrides.
- Connection requires running status, online assigned agent and supported resolved
  GameDig type/query port; missing type fails closed. It queries only saved agent
  IP/query port freshly, with 1-second socket timeout, 2.5-second attempt timeout,
  zero retries, then rechecks assignment/status/PID/IP/visibility/configuration.
  The flat result is `{ gameId, serverId, ipAddress, serverPort, connect,
  currentPlayers, maxPlayers, queriedAt, verified: true }`: queried counts, ISO
  timestamp and IPv6-bracketed saved launch endpoint, not GameDig's connect value.
- Validate returned IDs/IP/launch port, bind bare lexical `gameServerIp` (string)
  and `gameServerPort` (number) in a fresh scope **before** executing `game.join`
  with existing `run`, executable/player/install-path context. Runtime-object
  properties alone are insufficient. Admins choose arguments with existing Run/
  IP/port blocks; no new lookup occurs inside Run. Discard scope on failure or
  selection change. Missing Join or failed health prevents launch, without Play
  fallback or `server:ready` wait. Native selection and execution are not here.
- Join runtime must not provide `getOrStartServer`. Toolbox and UI/API/headless
  validation reject `get_or_start_server` even nested, shadow or disabled via
  [operation-context.ts](client/src/blocky/operation-context.ts). Raw admin JS is
  trusted, not statically sandboxed. Play acquisition is unchanged. Legacy
  `game_server_address` concatenates IP + ':' + port without IPv6 brackets; use
  separate values or canonical formatting for IPv6-sensitive arguments.
- Browsing/checking enforce visibility and `no-store`, with no install/start/stop,
  readiness writes or ready broadcasts. Desktop admins also cannot see Drafts.
  Connection allows 60/session/60s (`429` with `Retry-After`); four process-local
  probes, one per server, no queue, with `503`/`Retry-After: 1` when busy (also at
  the 10,000-session limiter cap). Other failures: `400` invalid/unsupported/policy,
  `404` hidden/missing/mismatched, `409` not-running/offline/changed, `502` query
  failure. Health proves reachability, not process identity, slots or ongoing health.
  SSRF defaults to deny-private; trusted LAN requires explicit
  `GAMEDIG_SSRF_DENY_PRIVATE=false` in `server/.env` and API restart.
- MCP accepts `operation: "join"` only for `kind: "game"`, including optional
  catalogue context. Server Join is rejected before lookup/read/write. Updates
  retain revision checks and atomic workspace/code saves. See
  [blockly-mcp.ts](server/src/modules/mcp/blockly-mcp.ts) and
  [client/src/api/servers.ts](client/src/api/servers.ts).

See [GAME_RUN_SCRIPTS.md](GAME_RUN_SCRIPTS.md) for an illustrative Run example.
The acquisition runtime below is a legacy Play reference, **not Join**.

> Companion doc: `.github/blockly-editor.agent.md` covers the Blockly API in depth (block anatomy,
> generator helpers, toolbox JSON, official plugins). This doc covers the **system** around it.

---

## 1. Architecture at a Glance

```
┌──────────────────────────────────────────────────────────────────────┐
│ Browser (Vue + Blockly)                                              │
│                                                                      │
│  CodeEditor.vue ──► workspace.ts ──► blocks.ts (registerBlocks +     │
│       │                    │          registerGenerators)            │
│       │                    │          blocky.ts (toolbox)            │
│       │                    │          theme.ts                       │
│       ▼                    ▼                                          │
│  update:modelValue ─► generated JavaScript (await run(...), etc.)    │
│  update:blocklyJson ─► Blockly workspace JSON                        │
└──────────────────────────────────────────────────────────────────────┘
              │  both stored on save
              ▼
┌──────────────────────────────────────────────────────────────────────┐
│ Laravel backend                                                      │
│                                                                      │
│  games / agent_games / packages tables                                │
│  *_script   (text/mediumText/longText) — generated JS                  │
│  *_blockly   (text/mediumText/longText) — workspace JSON               │
│                                                                      │
│  Web controllers (Inertia) ─► save scripts via Form Requests        │
│  API controllers (Sanctum)  ─► serve scripts to clients/agents       │
│  Agent HTTP calls           ─► POST scripts to agent :api_port       │
│  Reverb events              ─► games.{game_id} / agent.{agent_id}    │
│  Export endpoints           ─► game.json / game-server.json zips     │
└──────────────────────────────────────────────────────────────────────┘
              │
              ▼
┌──────────────────────────────────────────────────────────────────────┐
│ Agent (external, Windows)                                            │
│                                                                      │
│  Receives: game_server_id, *_script, *_blockly, executable,          │
│            server_port, max_players, server_config, archive          │
│  Executes the generated JS with its runtime implementation of:       │
│  run, runCommand, createFolder/File, remove, copy, move, registry,   │
│  hex files, find/replace, installer, archive, getOrStartServer, …    │
│  Reports back: PATCH install-status / run-status, PUT game status    │
└──────────────────────────────────────────────────────────────────────┘
```

**Key invariant:** every script has **two** DB companions — `*_script` (generated JS string) and
`*_blockly` (workspace JSON). Both are written on every workspace change. The visual editor is the
source of truth; never hand-edit `*_script` while Blockly is in use.

---

## 2. Key Files

| File | Purpose |
|------|---------|
| `resources/js/lib/blockly/blocks.ts` | `BLOCK_TYPES`, `registerBlocks()`, `registerGenerators()`, `setServerConfigs()`, `setCustomVars()` |
| `resources/js/lib/blockly/blocky.ts` | `createToolboxConfig()` (game/server), `createPackageToolboxConfig()`, named `toolboxConfig` export |
| `resources/js/lib/blockly/workspace.ts` | `Runtime` type, `createWorkspace()`, `generateCode()`, `generateJSON()`, `loadFromJSON()`, `validateBlocks()`, single-Start enforcement, disconnected-block hatching, shared clipboard |
| `resources/js/lib/blockly/theme.ts` | `createBlocklyTheme()` (light/dark, per-block styles) |
| `resources/js/components/CodeEditor.vue` | Vue wrapper: props (`modelValue`, `blocklyJson`, `toolboxDefinition`, `themeFactory`, `runtime`, plus `workspaceContainerId`/`height`/`fullscreenEnabled`/`fullscreenLabel`/`label`), emits (`update:modelValue`, `update:blocklyJson`, `change`, `ready`) |
| `resources/js/components/GameForm.vue` | Game create/edit: 5 editors (install/play/stop/query/uninstall), preview runtime stubs, default play script + default blockly JSON |
| `resources/js/pages/GameServers/Create.vue` / `Edit.vue` | Game server editors + preview runtime (`downloadServerConfig` stub only in `Edit.vue`) |
| `resources/js/pages/Packages/Create.vue` / `Edit.vue` | Package install editor |
| `app/Models/Game.php` | `games` table, script columns, `custom_vars_json`, package relationship |
| `app/Models/AgentGame.php` | `agent_games` pivot model — per-server script overrides + `getInstallScript()` etc. fallbacks |
| `app/Models/Package.php` | `packages` table (`install_script`, `install_blockly`) |
| `app/Http/Controllers/GameController.php` | Web resource controller (Inertia) |
| `app/Http/Controllers/GameServerController.php` | Web resource + install/uninstall/play/stop actions that call the agent |
| `app/Http/Controllers/PackageController.php` | Web resource for packages |
| `app/Http/Controllers/Api/GameController.php` | Sanctum API resource (`GameResource`) |
| `app/Http/Controllers/Api/GameServerController.php` | Server status/install/start/stop/getOrStart, `GameServerResource` |
| `app/Http/Controllers/Api/GameServerConfigController.php` | Public config list for agents |
| `app/Http/Controllers/Api/AgentGameController.php` | Agent → server status/heartbeat |
| `app/Http/Controllers/GameExportController.php` | Game export/import (`game.json`) |
| `app/Http/Controllers/GameServerExportController.php` | Game server export/import (`game-server.json`) |
| `app/Http/Controllers/PackageExportController.php` | Package export/import (`package.json`) |
| `app/Jobs/ExportGameJob.php` / `ExportGameServerJob.php` | Export zips + signed download URLs (`ExportGameServerJob` exists but the current endpoint streams inline) |
| `app/Jobs/TriggerAgentAction.php` | Fire-and-forget agent HTTP call with failover handling |
| `app/Events/GameServerReady.php` / `GameServerUnavailable.php` / `AgentGameStatusUpdated.php` | Reverb broadcasts |

---

## 3. Data Model

### 3.1 `games` table

| Column | Type | Notes |
|--------|------|-------|
| `install` | mediumText | Generated install JS |
| `install_blockly` | mediumText | Workspace JSON |
| `uninstall` / `uninstall_blockly` | mediumText | |
| `play` / `play_blockly` | mediumText | |
| `stop` / `stop_blockly` | mediumText | |
| `query` / `query_blockly` | mediumText | |
| `custom_vars_json` | mediumText | Legacy custom-var definitions (Custom Var frame era) |
| `needs_key` | int | When `1`, the game editor toolbox includes `gamekey_variable` |
| `executable`, `executables` | string/array | Default executable(s) |
| `type` | string | Steam/Epic/GOG/Origin/Uplay/Custom — also used as `gamedig_type` |

### 3.2 `agent_games` table (game server instance; Eloquent model `AgentGame` extends `Pivot`)

| Column | Type | Notes |
|--------|------|-------|
| `agent_id` | FK | Primary agent (nullable for pool servers) |
| `game_id` | FK | |
| `agent_assignment_type` | string | `unassigned` / `specific` / `os_type` |
| `agent_os_type` | string | For `os_type` pools |
| `is_installed` | bool | |
| `install_status` | string | `idle` / `installing` / `failed` |
| `status` | string | `stopped` / `starting` / `running` / `stopping` |
| `pid` | int | |
| `server_port` | string | |
| `max_players` | int | |
| `server_config` | json/array | |
| `archive` | string | Archive path/URL |
| `executable` | string | |
| `gamedig_type` | string | Falls back to `game.type` |
| `query_port` | string | |
| `install_script` / `install_blockly` | text / mediumText | Per-server overrides |
| `uninstall_script` / `uninstall_blockly` | text / mediumText | |
| `play_script` / `play_blockly` | text / mediumText | |
| `stop_script` / `stop_blockly` | text / mediumText | |
| `query_script` / `query_blockly` | text / mediumText | |

**Script fallback accessors** (always prefer the per-server value, else the game's):

```php
getInstallScript(): ?string   // $this->install_script   ?? $this->game->install
getUninstallScript(): ?string
getPlayScript(): ?string
getStopScript(): ?string
getQueryScript(): ?string
getArchive(): ?string
```

### 3.3 `agent_game_agents` pivot (assignment pool)

`sort_order`, `is_installed`, `install_status`, `status`, `pid`, `auto_start`.
Accessed via `AgentGame::assignedAgents()` (`belongsToMany` ordered by `sort_order`).

### 3.4 `packages` table

`name`, `description`, `version`, `silent_args`, `install_blockly` (longText), `install_script`
(longText, generated JS), `filename`, `url`, `size`.

### 3.5 `agent_game_configs` table

`name`, `description`, `filename`, `path`, `url`, `size` — config files downloadable by the
`download_server_config` block.

### 3.6 `agent_game_statistics` table

Key/value stats (`current_players`, etc.) via `getStatistic()` / `setStatistic()`.

---

## 4. The Generated-Script Runtime (Agent Contract)

Generated scripts are plain JavaScript: a linear chain of `await <fn>(...)` calls starting at the
**Start** block. The agent must provide a runtime object implementing every function the generators
can emit. This is the authoritative contract.

### 4.1 Function signatures

| Function | Signature | Emitted by |
|----------|-----------|------------|
| `run` | `(gameEXE: string, launchParams?: string \| Record<string, string>) => Promise<unknown> \| unknown` | `run_block` |
| `runCommand` | `(command: string, cwd: string, options?: { newWindow?: boolean; detached?: boolean }) => Promise<unknown> \| unknown` | `run_command` |
| `createFolder` | `(path: string, name: string) => Promise<unknown> \| unknown` | `create_folder` |
| `createFile` | `(path: string, name: string, lines: string[]) => Promise<unknown> \| unknown` | `create_file` |
| `removeFolder` | `(path: string, name: string) => Promise<unknown> \| unknown` | `remove_folder` |
| `removeFile` | `(path: string, name: string) => Promise<unknown> \| unknown` | `remove_file` |
| `copyFile` | `(srcPath, srcName, destPath, destName) => Promise<unknown> \| unknown` | `copy_file` |
| `copyFolder` | `(srcPath, srcName, destPath, destName) => Promise<unknown> \| unknown` | `copy_folder` |
| `moveFile` | `(srcPath, srcName, destPath, destName) => Promise<unknown> \| unknown` | `move_file` |
| `moveFolder` | `(srcPath, srcName, destPath, destName) => Promise<unknown> \| unknown` | `move_folder` |
| `updateRegistry` | `(hkey: string, path: string, name: string, data: string) => Promise<unknown> \| unknown` | `edit_registry` |
| `deleteRegistry` | `(hkey: string, path: string, name: string) => Promise<unknown> \| unknown` | `delete_registry` |
| `createHexFile` | `(path: string, name: string, bufferSize: number, sections: Array<{ address: string; data: string }>) => Promise<unknown> \| unknown` | `create_hex_file` |
| `toUtf16LE` | `(text: string) => string` | `utf16le_encode` |
| `toANSI` | `(text: string) => string` | `ansi_encode` |
| `findReplaceInFile` | `(path: string, filename: string, key: string, value: string) => Promise<unknown> \| unknown` | `find_replace_in_file` |
| `appendFile` | `(path: string, name: string, lines: string[]) => Promise<unknown> \| unknown` | `append_file` |
| `downloadServerConfig` | `(configName: string, destPath: string, destName: string, configUrl: string) => Promise<unknown> \| unknown` | `download_server_config` |
| `extractArchive` | `(srcPath: string, srcName: string, destPath: string) => Promise<unknown> \| unknown` | `extract_archive` |
| `runInstaller` | `(path: string, name: string, args: Array<string \| Record<string, string>) => Promise<unknown> \| unknown` | `run_installer` |
| `getOrStartServer` | `() => Promise<unknown> \| unknown` | `get_or_start_server` |

### 4.2 Runtime variables (injected into the script scope)

Generated code references these as bare identifiers:

| Identifier | Source block | Meaning |
|------------|--------------|---------|
| `executable` | `gameexe_variable` | Game/server executable path |
| `username` | `username_variable` | LAN username |
| `port` | `port_variable` | Server port |
| `maxPlayers` | `maxplayers_variable` | Max player count |
| `ipAddress` | `ip_variable` | Server IP |
| `id` | `gameid_variable` | Game ID |
| `name` | `gamename_variable` | Game display name |
| `installPath` | `installpath_variable` | Install directory |
| `gameType` | `gametype_variable` | Platform/type |
| `gameKey` | `gamekey_variable` | CD key (game editor, `needs_key === 1`) |
| `queryPort` | `queryport_variable` | GameDig query port |
| `packageFile` | `package_file_variable` | Downloaded installer full path |
| `packageLocation` | `package_location_variable` | Download directory |
| `gameServerIp` | `game_server_ip` | Filled by `getOrStartServer()` |
| `gameServerPort` | `game_server_port` | Filled by `getOrStartServer()` |

### 4.3 `getOrStartServer()` return contract

The generated wrapper accepts any object with **either** `ipAddress` / `ip` / `host` **and either**
`serverPort` / `port`:

```js
const __lnxHasServer = Boolean(
  __lnxServer &&
  typeof __lnxServer === "object" &&
  (__lnxServer.ipAddress || __lnxServer.ip || __lnxServer.host) &&
  (__lnxServer.serverPort || __lnxServer.port)
);
```

On success the runtime must also populate `gameServerIp` and `gameServerPort` in scope.

### 4.4 Browser preview runtime (not the agent)

`CodeEditor.vue` accepts an optional `runtime` prop used only for live preview. The app ships
console-logging stubs in `GameForm.vue` / `GameServers/Create.vue` / `GameServers/Edit.vue`.
These stubs are **not** the agent contract — the agent implements the real functions above.

> **Naming discrepancy to preserve when copying:** the generator emits `updateRegistry(hkey,
> path, name, data)` / `deleteRegistry(hkey, path, name)`, while `CodeEditor.vue`'s prop type
> exposes `editRegistry(hkey, path, name, type, data)` (5 args, and no `deleteRegistry` at all),
> and the app preview stubs expose `editRegistry(hkey, path, name, data)` (4 args). The agent
> runtime must expose the **generated** names and arities (`updateRegistry` 4 args,
> `deleteRegistry` 3 args) for scripts to work.

---

## 5. Block Catalogue

All blocks are registered in `blocks.ts` via `registerBlocks()` (shape) and `registerGenerators()`
(code). Colours are hex strings. Statement blocks use `setPreviousStatement`/`setNextStatement`
with check `'COMMAND'` unless noted; value blocks use `setOutput(true, 'String')`.

### 5.1 Shared blocks (game and server editors; the package editor only adds the Install blocks in §5.4 plus Text)

| Block type | Category / Colour | Shape & Fields | Generated code |
|------------|-------------------|----------------|----------------|
| `start_block` | — / `#6e39f5` | Dummy "Start"; next `COMMAND` | `''` (entry point; only one allowed) |
| `run_block` | Run / `#2ea85a` | Value `gameEXE` (shadow `gameexe_variable`); statement `launchParams` (check `key_value_pair`) | `await run(gameExe, {…});` or `await run(gameExe, "raw");` |
| `key_value_pair` | Run / `#227a3f` | Field `KEY` (text, default `key`); value `VALUE_INPUT`; chain check `key_value_pair` | `''` (consumed by `run_block`) |
| `key_equals_value_pair` | Run / `#227a3f` | Field `KEY`; value `VALUE_INPUT`; chain check `key_value_pair` | `''` (consumed by `run_block`) |
| `create_folder` | Folder / `#3da882` | Values `PATH`, `NAME` | `await createFolder(path, name);` |
| `remove_folder` | Folder / `#3da882` | Values `PATH`, `NAME` | `await removeFolder(path, name);` |
| `copy_folder` | Folder / `#3da882` | Values `SRC_PATH`, `SRC_NAME`, `DEST_PATH`, `DEST_NAME` | `await copyFolder(srcPath, srcName, destPath, destName);` |
| `move_folder` | Folder / `#3da882` | Values `SRC_PATH`, `SRC_NAME`, `DEST_PATH`, `DEST_NAME` | `await moveFolder(srcPath, srcName, destPath, destName);` |
| `create_file` | File / `#5b93d4` | Values `PATH`, `NAME`; statement `LINES` (check `line_literal`) | `await createFile(path, name, [line, …]);` |
| `remove_file` | File / `#5b93d4` | Values `PATH`, `NAME` | `await removeFile(path, name);` |
| `copy_file` | File / `#5b93d4` | Values `SRC_PATH`, `SRC_NAME`, `DEST_PATH`, `DEST_NAME` | `await copyFile(srcPath, srcName, destPath, destName);` |
| `move_file` | File / `#5b93d4` | Values `SRC_PATH`, `SRC_NAME`, `DEST_PATH`, `DEST_NAME` | `await moveFile(srcPath, srcName, destPath, destName);` |
| `append_file` | File / `#5b93d4` | Values `PATH`, `NAME`; statement `LINES` (check `line_literal`) | `await appendFile(path, name, [line, …]);` |
| `line_literal` | File / `#3d6fa8` | Value `VALUE_INPUT`; chain check `line_literal` | `''` (consumed by `create_file`/`append_file`) |
| `find_replace_in_file` | File / `#5b93d4` | Values `PATH`, `FILENAME`, `KEY`, `VALUE` | `await findReplaceInFile(path, filename, key, value);` |
| `create_hex_file` | Hex File / `#6c5292` | Values `PATH`, `NAME`; field `BUFFER_SIZE` (number, default `65536`, min `1`); statement `SECTIONS` (check `hex_section`) | `await createHexFile(path, name, bufferSize, [{ address, data }, …]);` |
| `hex_section` | Hex File / `#3d2a55` | Values `ADDRESS`, `DATA`; chain check `hex_section` | `''` (consumed by `create_hex_file`) |
| `utf16le_encode` | Hex File / `#6c5292` | Value `TEXT` | `toUtf16LE(text)` (value) |
| `ansi_encode` | Hex File / `#6c5292` | Value `TEXT` | `toANSI(text)` (value) |
| `edit_registry` | Registry / `#e05252` | Dropdown `HKEY` (5 hives); values `PATH`, `NAME`, `DATA` | `await updateRegistry("HKEY", path, name, data);` |
| `delete_registry` | Registry / `#e05252` | Dropdown `HKEY`; values `PATH`, `NAME` | `await deleteRegistry("HKEY", path, name);` |
| `text_literal` | Text / `#d7c768` | Field `VALUE` (text) | `` `${value}` `` (template literal; not in toolbox) |
| `text_compose` | Text / `#d7c768` | Mutator; value `VALUE_INPUT` + `VALUE_INPUT_N`; shadow `text_literal` | merged template literal (see §6.2) |
| `text_compose_container` | Text / `#d7c768` | Mutator container; statement `STACK` | — |
| `text_compose_item` | Text / `#d7c768` | Mutator item | — |
| `set_variable` | Custom Vars / `#c96a1a` | Field `VAR_NAME` (default `MY_VAR`); value `VALUE` | `let NAME = value;` |
| `get_variable` | Custom Vars / `#c96a1a` | Dropdown `VAR_NAME` (populated from `set_variable` blocks in workspace) | `NAME` (value) |

**Registry hives:** `HKEY_CURRENT_USER`, `HKEY_LOCAL_MACHINE`, `HKEY_CLASSES_ROOT`,
`HKEY_USERS`, `HKEY_CURRENT_CONFIG`.

### 5.2 Game-editor-only blocks

| Block type | Category / Colour | Shape & Fields | Generated code |
|------------|-------------------|----------------|----------------|
| `get_or_start_server` | Agent / `#7566c2` | Statements `DO` ("then") and `FALLBACK` ("fallback"), check `COMMAND` | try/catch wrapper (see §6.5) |
| `game_server_ip` | Agent / `#7566c2` | Value | `gameServerIp` |
| `game_server_port` | Agent / `#7566c2` | Value | `gameServerPort` |
| `game_server_address` | Agent / `#7566c2` | Value | `gameServerIp + ":" + gameServerPort` |

### 5.3 Server-editor-only blocks

| Block type | Category / Colour | Shape & Fields | Generated code |
|------------|-------------------|----------------|----------------|
| `run_command` | Run / `#2ea85a` | Values `COMMAND`, `CWD` (both shadow `text_compose`) | `await runCommand(command, cwd, { newWindow: true, detached: true });` |
| `download_server_config` | Configs / `#e8913a` | Dropdown `CONFIG_NAME` (from `setServerConfigs()`); value `DEST_PATH` | `await downloadServerConfig(configName, destPath, configName, configUrl);` |

### 5.4 Package-editor-only blocks

| Block type | Category / Colour | Shape & Fields | Generated code |
|------------|-------------------|----------------|----------------|
| `package_file_variable` | Variables / `#c87941` | Value | `packageFile` |
| `package_location_variable` | Variables / `#c87941` | Value | `packageLocation` |
| `extract_archive` | Install / `#c87941` | Values `SRC_PATH`, `SRC_NAME`, `DEST_PATH` | `await extractArchive(srcPath, srcName, destPath);` |
| `run_installer` | Install / `#c87941` | Values `PATH`, `NAME` (shadows `text_compose`); statement `args` (check `INSTALLER_ARG_ITEM`) | `await runInstaller(path, name, [arg, …]);` |
| `installer_arg` | Install / `#a0622e` | Field `KEY` (default `/S`); value `VALUE_INPUT`; chain check `INSTALLER_ARG_ITEM` | contributes `{ "key": value }` to the args array |
| `installer_arg_string` | Install / `#a0622e` | Value `VALUE_INPUT`; chain check `INSTALLER_ARG_ITEM` | contributes a plain string to the args array |

### 5.5 Legacy blocks (registered, **not** in any toolbox)

`custom_var_frame`, `define_custom_var`, `custom_variable` — kept only so old workspace JSON still
deserializes. `custom_variable` resolves framed `define_custom_var` blocks and inlines the define's
`VALUE` code. Do not add them back to the toolbox; use `set_variable` / `get_variable`.

### 5.6 Toolbox composition

| Editor | Toolbox |
|--------|---------|
| Game (`editorType: 'game'`) | Run, File, **Agent**, Hex File, Folder, Registry, Variables (game), Custom Vars, Text |
| Server (`editorType: 'server'`) | Run (incl. `run_command`), File, **Configs**, Hex File, Folder, Registry, Variables (server), Custom Vars, Text |
| Package (`createPackageToolboxConfig`) | Install, Variables (`package_file_variable`, `package_location_variable`), Text |

**Game variables:** `gameexe_variable`, `username_variable`, `gameid_variable`,
`gamename_variable`, `installpath_variable`, `gametype_variable` (+ `gamekey_variable` when
`includeGameKey`).

**Server variables:** `gameexe_variable`, `port_variable`, `maxplayers_variable`, `ip_variable`,
`gameid_variable`, `gamename_variable`, `installpath_variable`, `gametype_variable`,
`queryport_variable`.

`blocky.ts` also exports a named `toolboxConfig` (used only as a fallback if no toolbox definition
is passed to `createWorkspace`). It contains Run/File/Configs/Hex File/Folder/Registry/Variables/
Text.

---

## 6. Code Generation Rules

`generateCode(workspace)` calls `jsGenerator.blockToCode(startBlock)` — only blocks reachable from
the **Start** block chain are emitted. Disconnected blocks are skipped (and visually hatched).

### 6.1 Template-literal engine

The generators build JavaScript **template literals**, not string concatenation:

- `toTemplateLiteral(value)` — escapes `` ` ``, `${`, `\` and supports `{{ token }}` interpolation.
- `toTemplateSegment(code)` — inlines already-quoted/template-literal code; wraps bare expressions
  in `${…}`.
- `mergeAsTemplateLiteral(parts)` — joins segments into one `` `…` `` literal.

### 6.2 `text_compose`

Each `VALUE_INPUT` / `VALUE_INPUT_N` part becomes a segment. If the connected block is one of the
"line variable" types (`gameexe_variable`, `username_variable`, `gameid_variable`,
`gamename_variable`, `installpath_variable`, `gametype_variable`, `gamekey_variable`,
`queryport_variable`), the segment is emitted as `` `${expression}` `` so the runtime variable is
referenced. Everything else is inlined. `text_compose` blocks actively unplug nested `text_compose`
children (they cannot be nested).

### 6.3 `run_block` launch params

- `key_value_pair` → object form: `{ "key": value, … }`.
- `key_equals_value_pair` → raw form: `key=value` joined by spaces into one string.
- **If any `key_equals_value_pair` is present, the entire launch params value becomes a raw
  string** (backward-compatible path).

### 6.4 File/line blocks

`create_file` / `append_file` walk their `LINES` statement chain and collect each `line_literal`'s
`VALUE_INPUT` code into an array literal. `line_literal` and `hex_section` generators return `''`.

### 6.5 `get_or_start_server`

```js
let __lnxServer = null;
let __lnxServerError = null;
try {
  if (typeof getOrStartServer !== "function") {
    throw new Error("Get or Start Server runtime is missing getOrStartServer().");
  }
  __lnxServer = await getOrStartServer();
} catch (error) {
  __lnxServerError = error;
}
const __lnxHasServer = Boolean(__lnxServer && typeof __lnxServer === "object" && (__lnxServer.ipAddress || __lnxServer.ip || __lnxServer.host) && (__lnxServer.serverPort || __lnxServer.port));
if (__lnxHasServer) {
  // DO blocks
} else {
  // FALLBACK blocks, or:
  throw (__lnxServerError ?? new Error("No server available (no agents online or server not ready)."));
}
```

Only the server acquisition is wrapped in try/catch — errors inside `DO` propagate normally.

### 6.6 Custom variables

- `set_variable` emits `let NAME = value;` (a real JS variable).
- `get_variable` emits the bare identifier `NAME`.
- Always place `set_variable` before any `get_variable` that references it.

### 6.7 Installer args

`run_installer` collects `installer_arg` items as `{ "key": value }` objects and
`installer_arg_string` items as plain strings, producing e.g.:
`await runInstaller(path, name, [{"/S": ""}, "/NORESTART"]);`

---

## 7. Server-Side Logic

### 7.1 Web routes (`routes/web.php`, all `auth` + `verified`; export/import also require `admin`)

| Route | Controller | Purpose |
|-------|------------|---------|
| `GET/POST/PUT /games` | `GameController` (resource) | Game CRUD; saves all 5 script pairs |
| `GET /games/{game}/export` | `GameExportController@export` | Queue export job |
| `GET /games/export/{token}/download` | `GameExportController@download` | Signed download |
| `POST /games/import-zip` | `GameExportController@import` | Import `game.json` |
| `GET/POST/PUT /game-servers` | `GameServerController` (resource) | Server CRUD |
| `POST /game-servers/{id}/install` | `GameServerController@install` | → agent install |
| `POST /game-servers/{id}/uninstall` | `GameServerController@uninstall` | → agent uninstall |
| `POST /game-servers/{id}/play` | `GameServerController@play` | → agent start |
| `POST /game-servers/{id}/stop` | `GameServerController@stop` | → agent stop |
| `POST/DELETE /game-servers/{id}/configs` | `GameServerConfigController` | Config upload/delete |
| `GET /game-servers/{id}/export` | `GameServerExportController@export` | Stream export zip (admin) |
| `POST /game-servers/import-zip` | `GameServerExportController@import` | Import |
| `GET/POST/PUT /packages` | `PackageController` (resource) | Package CRUD; saves install script pair |
| `GET /packages/{id}/export` | `PackageExportController@export` | Stream export zip (admin) |
| `POST /packages/import-zip` | `PackageExportController@import` | Import |

### 7.2 API routes (`routes/api.php`)

| Route | Controller | Auth | Purpose |
|-------|------------|------|---------|
| `GET /api/games` … | `Api\GameController` (apiResource) | Sanctum | `GameResource` — scripts **but not** `*_blockly` |
| `GET /api/game-servers` | `Api\GameServerController@index` | public | `GameServerResource` paginated |
| `GET /api/game-servers/{id}` | `show` | public | Single server incl. all script pairs |
| `GET /api/game-servers/{id}/configs` | `Api\GameServerConfigController@index` | public | Config list for agents |
| `PATCH /api/game-servers/{id}/install-status` | `updateInstallStatus` | public | Agent reports install result |
| `PATCH /api/game-servers/{id}/run-status` | `updateRunStatus` | public | Agent reports run state; broadcasts `game.server.ready` when `running` |
| `POST /api/game-servers/{id}/install` | `install` | public | Trigger install |
| `POST /api/game-servers/{id}/uninstall` | `uninstall` | public | Trigger uninstall |
| `POST /api/game-servers/{id}/start` | `start` | public | Trigger start |
| `POST /api/game-servers/{id}/stop` | `stop` | public | Trigger stop |
| `POST /api/games/{game}/get-or-start` | `getOrStart` | Sanctum | Client asks for a running server |
| `GET /api/agents/{agent}/games` | `Api\AgentGameController@index` | public | List games for an agent |
| `PUT /api/agents/{agent}/games/{game}/status` | `updateStatus` | Sanctum | Agent status update |
| `POST /api/agents/{agent}/games/{game}/heartbeat` | `heartbeat` | Sanctum | Agent heartbeat |

### 7.3 Validation

`StoreGameRequest` / `UpdateGameRequest` accept `install`, `install_blockly`, `uninstall`,
`uninstall_blockly`, `play`, `play_blockly`, `stop`, `stop_blockly`, `query`, `query_blockly`,
`custom_vars_json` (all nullable strings). `GameServerController@store/@update` validate the same
script pairs plus `server_port`, `max_players`, `executable`, `server_config`, `configs`. Packages
use `StorePackageRequest` / `UpdatePackageRequest` (`install_script`, `install_blockly`).

### 7.4 `getOrStart` algorithm (`Api\GameServerController@getOrStart`)

Called by the game client (the `get_or_start_server` block's runtime). Returns **200** with
connection details when a server is already running, or **202** with `{ channel, event }` when the
client must wait on the WebSocket.

**Specific / os_type pool path:**

1. **Priority 1 — running pivot:** least-loaded first; live-ping the agent. On success broadcast
   `GameServerReady` and return `200 { ip_address, server_port, max_players, game_id }`. Dead
   agents are marked offline (triggers failover).
2. **Priority 2 — starting pivot:** if `< 2 min` old, return `202` (wait on WS). If stuck `> 2 min`,
   reset pivot to `stopped` and fall through.
3. **Priority 3 — installed + stopped pivot:** live-ping, then `TriggerAgentAction` → agent
   `/start`, return `202`.
4. **Priority 3.5 — installing pivot:** ensure `auto_start` is set, return `202`.
5. **Priority 4 — auto-install:** pick least-loaded idle agent, set `auto_start`, dispatch install,
   return `202`.
6. Otherwise broadcast `GameServerUnavailable` and return `503`.

**Unassigned fallback:** running → `200`; starting → `202`; stopped → trigger start; else `503`.

Stale-heartbeat agents are marked offline immediately so the priority logic skips them.

### 7.5 Agent HTTP protocol (server → agent)

Base URL: `http://{agent.ip_address}:{agent.api_port}`. All calls are `POST` JSON.

| Endpoint | Payload |
|----------|---------|
| `/game-servers/{id}/install` | `game_server_id`, `archive`, `archive_checksum`, `gamedig_type`, `query_port`, `executable`, `server_port`, `max_players`, `server_config`, `install_script`, `install_blockly` |
| `/game-servers/{id}/uninstall` | `game_server_id`, `gamedig_type`, `query_port`, `executable`, `uninstall_script`, `uninstall_blockly` |
| `/game-servers/{id}/start` | `game_server_id`, `gamedig_type`, `query_port`, `server_port`, `max_players`, `executable`, `server_config`, `play_script`, `play_blockly` |
| `/game-servers/{id}/stop` | `game_server_id`, `gamedig_type`, `query_port`, `pid`, `executable`, `stop_script`, `stop_blockly` |

The web `GameServerController` sends the core fields; the API `GameServerController` and the
`getOrStart` `TriggerAgentAction` path add `gamedig_type`/`query_port`.

`TriggerAgentAction` (queued, `tries: 1`, 5s timeout) is used for fire-and-forget triggers so the API
can return `202` immediately. It handles:
- `400` body containing `already installed` → sync pivot to installed (+ auto-start if waiting).
- Connection failure → mark agent offline (observer → `HandleAgentOffline` → failover).
- Reset stuck `installing` pivots.

### 7.6 Agent → server status protocol

| Endpoint | Body |
|----------|------|
| `PATCH /api/game-servers/{id}/install-status` | `is_installed` (bool), `agent_id?` |
| `PATCH /api/game-servers/{id}/run-status` | `status` (`stopped`/`starting`/`running`/`stopping`), `current_players?`, `max_players?`, `pid?`, `agent_id?` |
| `PUT /api/agents/{agent}/games/{game}/status` | `status`, `current_players?`, `max_players?`, `server_port?`, `server_config?`, `is_installed?`, `statistics?` |
| `POST /api/agents/{agent}/games/{game}/heartbeat` | `current_players?`, `status?`, `statistics?` |

`updateRunStatus` clears `pid` when stopped, updates pivot status for pool servers, writes
`current_players` to statistics, broadcasts `AgentGameStatusUpdated`, and broadcasts
`GameServerReady` when the new status is `running`.

### 7.7 Reverb events & channels

| Event | Channel | `broadcastAs` | When |
|-------|---------|---------------|------|
| `GameServerReady` | `games.{game_id}` (public) | `game.server.ready` | Server transitions to running (or getOrStart finds one) |
| `GameServerUnavailable` | `games.{game_id}` | `game.server.unavailable` | No agents available / all offline |
| `AgentGameStatusUpdated` | `agent.{agent_id}` | `game.status.updated` | Any status/statistics change |
| `GameCreated` / `GameDeleted` | `games` | `game.created` / `game.deleted` | Game created / deleted |
| `GameUpdated` | `games`, `games.{id}` | `game.updated` | Game updated |
| `GameKeyCreated/Updated/Deleted` | `game-keys`, `games.{id}.keys` | `game-key.created` / `.updated` / `.deleted` | Key changes |
| `GameSessionCreated/Updated` | `game-sessions`, `game-sessions.{id}`, `users.{user_id}.game-sessions`, `games.{game_id}.game-sessions` | `game-session.created` / `.updated` | Session changes |
| `GameSessionDeleted` | `game-sessions`, `users.{user_id}.game-sessions`, `games.{game_id}.game-sessions` | `game-session.deleted` | Session deleted |

Broadcast driver is **Reverb** (`config/broadcasting.php`, `BROADCAST_CONNECTION=reverb`).
`ServerStatsController@reverb` exposes connection details to clients.

---

## 8. Export / Import

### 8.1 Game export (`ExportGameJob` → `game.json`)

Modes: `full` (game.json + bundled images + archive), `config` (game.json incl. keys, no binaries),
`keys` (minimal game.json with keys). `game.json` includes `install`/`install_blockly`,
`uninstall`/`uninstall_blockly`, `play`/`play_blockly`, `stop`/`stop_blockly`, `game_keys`, and game
metadata. Note: `query`/`query_blockly` and `custom_vars_json` are **not** exported. Download URL is
a signed route valid 2 hours; progress/ready events broadcast to the user.

### 8.2 Game server export (`game-server.json`)

`GameServerExportController@export` streams the zip synchronously (admin only): `game-server.json`
plus the archive and config files. The JSON includes all 5 script pairs, `server_port`,
`max_players`, `server_config`, `executable`, `game_id`/`game_name`, `archive_filename`, and config
metadata. `ExportGameServerJob` builds the same JSON/zip asynchronously with signed download URLs,
but the current endpoint does not dispatch it. Import recreates the `AgentGame` row.

### 8.3 Package export (`PackageExportController` → `package.json`)

`package.json` includes `name`, `version`, `description`, `install_script`, `install_blockly`, and
`filename`; the installer binary is bundled at `installer/<filename>`. `silent_args` is **not**
exported.

---

## 9. Persistence Model & Fallbacks

- **Two columns per script:** `*_script` = generated JS, `*_blockly` = workspace JSON. Both are
  updated on every workspace change via `CodeEditor`'s emits. The visual editor is authoritative.
- **Per-server overrides:** `agent_games.*_script` / `*_blockly` override the game's scripts for that
  server; `AgentGame::getInstallScript()` etc. fall back to the parent `Game`.
- **API exposure:** `GameServerResource` includes both script pairs; `GameResource` includes
  `install`/`uninstall`/`play`/`stop` scripts but **not** the blockly JSON.
- **Default play script:** `GameForm.vue` seeds `play` with `start "" "%GAME_EXE%"` and a default
  Blockly JSON containing a Start → Run (`gameexe_variable` shadow) chain.
- **Custom vars:** `custom_vars_json` on `games` is the legacy store; the current Custom Vars
  category uses `set_variable`/`get_variable` (real JS `let` bindings).

---

## 10. Adding a New Block (4-step)

1. **`BLOCK_TYPES`** in `blocks.ts` — add the type string.
2. **`registerBlocks()`** — define the shape (`init()` with inputs/fields, `setColour`,
   `setTooltip`, `setPreviousStatement`/`setNextStatement`/`setOutput`, optional `setOnChange`).
3. **`registerGenerators()`** — register the JS generator (statement blocks return a string; value
   blocks return `[code, order]`).
4. **`blocky.ts`** — add `{ kind: "block", type: "…" }` to the correct toolbox `contents`.

If the block needs a new runtime function:
- add it to the `Runtime` type in `workspace.ts` (preview),
- implement it in the agent runtime (the real contract),
- optionally add a preview stub in the page's `blocklyRuntime` object.

---

## 11. Common Pitfalls

- **Block not appearing in toolbox:** the type string must match exactly in `BLOCK_TYPES`, the
  `init()` guard, the generator registration, and the toolbox entry.
- **Statement vs value output:** command blocks use `setPreviousStatement`/`setNextStatement` with
  check `'COMMAND'`; value blocks use `setOutput(true, 'String')` (mutually exclusive).
- **`setServerConfigs` timing:** call it *before* mounting `CodeEditor` — the dropdown reads
  `_serverConfigs` at block creation time.
- **`text_compose` nesting:** actively unplugs nested `text_compose` children. Don't nest them.
- **Custom Vars ordering:** `set_variable` must appear before any `get_variable` referencing it.
- **Legacy blocks:** `custom_var_frame`, `define_custom_var`, `custom_variable` are registered for
  deserialization only — do not add them to the toolbox.
- **Category guards:** Agent category only when `!isServer`; Configs category only when `isServer`.
  Don't swap the conditions.
- **`setEnabled` removed in Blockly v12:** use `block.setDisabledReason(true, 'reason')` /
  `setDisabledReason(false, 'reason')`.
- **Generated vs preview runtime names:** generators emit `updateRegistry`/`deleteRegistry`; preview
  stubs may call it `editRegistry`. The agent must implement the generated names.
- **`downloadServerConfig` arity:** generator emits 4 args `(configName, destPath, destName,
  configUrl)`; preview stubs may accept 3. The agent must accept all 4.
- **Only one Start block:** `enforceSingleStart()` disposes extras on `BLOCK_CREATE`.
- **Disconnected blocks are not generated:** `generateCode()` walks from the Start block; hatched
  blocks are skipped.
- **After edits:** run `get_errors` on `blocks.ts`, `blocky.ts`, and `workspace.ts`.

---

## 12. Reference Links

| Resource | URL |
|----------|-----|
| Blockly Codelabs | https://blocklycodelabs.dev/ |
| Define blocks (JSON & JS) | https://developers.google.com/blockly/guides/create-custom-blocks/define/json-and-js |
| Block-code generators | https://developers.google.com/blockly/guides/create-custom-blocks/code-generation/block-code |
| Operator precedence | https://developers.google.com/blockly/guides/create-custom-blocks/code-generation/operator-precedence |
| Toolbox (category) | https://developers.google.com/blockly/guides/configure/web/toolboxes/category |
| Save and load (serialization) | https://developers.google.com/blockly/guides/configure/web/serialization |
| Blockly reference | https://developers.google.com/blockly/reference/js/blockly |
| Reverb | https://laravel.com/docs/reverb |
| Laravel Queues | https://laravel.com/docs/queues |
