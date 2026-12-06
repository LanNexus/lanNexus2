# Authenticated lifecycle execution

See [README.md](README.md) for setup, transport opt-in, logging retention, and
troubleshooting. This runtime supports a subset of saved ServerV2-generated
helpers on native Linux and Windows, not full legacy compatibility. Native
Windows smoke coverage exercises Bun workers and shell launches, but deployment
hosts must still verify game-server compatibility and process-tree cleanup.

Execution is enabled only over HTTPS, or with the explicit insecure-execution
configuration flag for a trusted LAN. Legacy HTTP jobs and `jobs.jsonl` are never
executed. Commands are durably deduplicated in `authenticated-lifecycle.sqlite`
before acknowledgment. Normal admission allows 64 queued/active commands, with
32 additional slots reserved for stop/uninstall cleanup. At most two scripts run
at a time, serialized per server. Eight slots cover managed servers and accepted
in-flight starts; duplicate starts are rejected. A failed termination can retain
a managed worker and its start slot, but Windows worker exit is not proof of
descendant cleanup (see below). Interrupted scripts are not replayed on restart;
recovery can report stopped without verifying that Windows descendants are gone.

The `lifecycle:v1` wire envelope is limited to 512 KiB with a maximum 60-second
validity window. Wrong-target, expired, conflicting, or over-capacity commands
are rejected. Duplicate IDs with identical content are acknowledged without
running again. Acceptance means queued, not completed; a lost acknowledgment
does not prove rejection.

Agents advertising `lifecycle:completion:v1` also report the command ID with
explicit stop and uninstall results. The controller uses a matching successful
result to advance Restart or Reinstall. Recovery reports and heartbeats do not
confirm completion of those steps.

Start and stop require a completed installation for the current controller,
agent, and server, plus an existing install directory. Install, uninstall, and
run commands cannot overlap for the same server, except that a stop can queue
behind a start. A stop can still terminate an owned process if its files disappear.

The journal admits at most 1,024 command records, reserving cleanup capacity and
retaining deduplication through the validity window plus 30 seconds. Completed
script payloads are compacted; the latest recovery record per controller/agent/
server is retained. A 64 MiB database-page ceiling and additional admission
budgets protect report/cleanup space; this is not a combined DB/WAL disk quota.
`JOURNAL_CAPACITY` or `STORAGE_UNAVAILABLE` rejects new work before acceptance.

Install trees are separate from agent credentials and journal state, scoped by
controller URL, agent identity, and server ID. The worker is a separate Bun
process with automatic `.env` loading disabled and a sanitized, platform-specific
environment, not a copy of the credential-bearing agent's environment.
Administrator JavaScript is trusted code, **not a sandbox**:
it runs with the agent OS account's permissions. Run the agent as a dedicated,
unprivileged account. Saved generated JavaScript is authoritative; Blockly JSON
is never regenerated. A meaningful workspace without generated code is rejected.

## Supported helpers

- `run(executable, string | Record<string,string>, options?)`: starts an executable under
  the install root or an allowed Windows profile path. Object entries preserve argument boundaries and order; raw
  strings support single/double quoted arguments and escaped whitespace, without
  shell expansion. Start operations must spawn exactly one tracked process.
  Windows runs the executable through `cmd.exe /d /v:on /s /c`, keeping key/value
  arguments literal and using the install root as the working directory.
  Linux keeps direct executable launch. Output is captured in agent logs.
  `{ consoleWindow: true }` fails explicitly because opening a separate Windows
  console requires a native launcher. No controller or client update is required.
- `runCommand(command, cwd, options)`: runs `/bin/sh -c` on Linux or
  `cmd.exe /d /s /c` on Windows in an install-tree or explicitly allowed Windows
  profile working directory. It waits for successful exit by default, including
  during start.
  During start, explicit `{ detached: true }` tracks the command as the server
  launch instead. `{ consoleWindow: true }` is unsupported; command output is
  captured in agent logs. Legacy `newWindow` remains ignored. Commands remain
  owned by the agent.
- `runInstaller(path, name, args)`: awaits an executable, with ordered mixed
  string/object arguments. This does not implement Windows MSI elevation.
- `createFolder`, `createFile`, `appendFile`, `removeFolder`, `removeFile`,
  `copyFile`, `moveFile`, `moveFolder`, `findReplaceInFile`, `createHexFile`,
  `toUtf16LE`, `toANSI`, and `log`.
- `downloadServerConfig(configName, destPath, destName, configUrl)` and
  `extractArchive(srcPath, srcName, destPath)`.
- `signBytes(bytes, { algorithm: 'HMAC-SHA1', keyHex })`: returns a lowercase
  hexadecimal signature. `bytes` can be a hexadecimal string or a `Uint8Array`;
  `keyHex` must be hexadecimal. Hexadecimal strings must have an even number of
  digits. `hexToBytes(hex)` converts hexadecimal text to a `Uint8Array` and
  rejects malformed input. This helper remains for existing HMAC scripts.
  The Blockly Signing category now supplies a separate plain SHA-1 prefix-plus-data
  block using `globalThis.crypto.subtle`; its result is hexadecimal text.
  Set/Get Variable blocks retain values only within the current script, not
  across lifecycle tabs or worker executions. Keys entered into blocks are saved
  in the script and workspace; they are not secret storage.

Script file paths, executable paths, and working directories normally resolve
within the server install directory. On Windows, a path beginning with
`%USERPROFILE%` instead resolves beneath the profile of the account running the
agent, for example
`%USERPROFILE%\Documents\Battlefield 2\ServerConfigs`. The path must
remain inside that profile; traversal and reparse paths are rejected. File
helpers can modify or delete profile files, but cannot remove or move the profile
root. This does not expand placeholders inside command text or arguments.

All generated bare context names are supplied. Game ID/name/type come from game
metadata, not the server identity or GameDig query type. Missing optional values
are empty strings. Player-specific username/key data is not available to a
dedicated-server worker.

Registry helpers, `getOrStartServer`, and recursive `copyFolder` explicitly fail
as unsupported. Managed servers must remain in the foreground; self-daemonizing
executables are unsupported. Stop targets only the locally owned process tree,
never a remotely supplied PID.

## Platform behavior

Linux process ownership uses the worker's POSIX process group. Windows runs the
worker directly under Bun and uses `taskkill /T /F` on the agent-owned worker PID
to stop its process tree. This is weaker than kernel Job Object ownership:
detached descendants may escape, so deployments that require strict process-tree
containment should not rely on this backend. Worker exit can be accepted without
running `taskkill`, or after `taskkill` fails, so a stopped report does not prove
descendant cleanup. On IPC disconnect the worker attempts `taskkill` only for a
still-live tracked managed process, then exits even if cleanup fails. Abrupt
worker termination need not run that handler. Restart recovery downgrades run
reports to stopped without a durable tree-empty check or termination of persisted
PIDs. Verify actual processes before reuse after interruption.

`run` launches through `cmd.exe` on Windows and directly on Linux. Arguments
remain literal: `%USERPROFILE%`, `@HOME@`, and shell operators in argument values
are not expanded or interpreted. `runInstaller` still launches directly.
Neither helper automatically handles `.bat`/`.cmd` files. Use `runCommand` explicitly for
shell commands. Its syntax is platform-specific: POSIX shell on Linux, Windows
command-shell syntax on Windows, not PowerShell. Prefer object arguments for
`run` to preserve argument boundaries, especially for paths containing spaces.
Windows installers run with the agent account's existing privileges; there is
no UAC prompt, elevation, registry support, or Windows service installer.

Windows managed starts report the shell PID for both `run` and
`runCommand`. `runCommand` passes command text to `cmd.exe`; use it for `.bat`
and `.cmd` files. Standard output and errors are forwarded to agent logs.
`consoleWindow: true` is unsupported on all platforms.

On Windows, the worker and launched executables receive the agent account's
`USERPROFILE` as both `USERPROFILE` and `HOME`, matching
the profile used by `%USERPROFILE%` file helpers. An unavailable or non-local
absolute `USERPROFILE` fails execution explicitly. `TEMP` and `TMP` remain scoped
to the instance, and the rest of the agent environment (including credentials) is
not inherited. Linux keeps its instance-scoped `HOME`.
BF2 determines how to resolve `@HOME@`; verify custom config paths separately.
Every referenced config, including the map list, must already exist or be downloaded
by the saved script. Saved scripts and files are not rewritten.

This default applies to future Windows managed starts only. Install/uninstall
helpers retain redirected output. Restart the local agent after updating; the
remote controller need not change. Existing command authentication still gates
execution, and already-running processes are not retroactively changed.

Helper paths use the host platform's rules and normally stay within the server
install root; explicit Windows `%USERPROFILE%` paths may use the account profile
as described above. Do not reuse Linux absolute paths on Windows. Keep the
installation and state private with Windows ACLs; POSIX permission bits alone are not an ACL
policy. Script helpers are safety guards, not a security sandbox.

Saved JavaScript and Blockly workspaces are not rewritten when changing host OS.
Review binaries, paths, shell syntax, dependencies, and launch arguments before
assigning a server to a Windows or Linux agent. For example, the Linux `chmod`
step below is not a Windows install step. Use a native Windows executable in
the corresponding Windows archive and save an explicitly reviewed server script.

## Configuration values

The Blockly `get_config_value` expression, shown as **get [key]**, generates
`getConfigValue(key)`. Deploy an updated agent supporting this helper before
dispatching scripts that use the block; older agents cannot execute them.

The synchronous helper reads an exact own key from the authenticated command's
`server_config` snapshot, not from a live API request. It preserves the saved
value's type, including `false`, `0`, empty strings, objects, arrays, and `null`.
A missing key or unset/non-object configuration throws a clear error rather
than silently substituting a value; inherited properties are not settings.

```javascript
const port = getConfigValue('port');
await run(executable, { '--port': String(port) });
```

Generated scripts contain the key, not the configured value. Save values on the
server's detail page before dispatching a new command to use them. Already
accepted commands retain their original snapshot, even while queued. Field
definitions on Edit and uploaded config files are separate from these values;
use `downloadServerConfig` for files. Neither config values nor uploaded files
are secret storage: server resources expose values and upload URLs are public.

The Server Variables toolbox also exposes `reconPort` and `reconPassword`, read
from the server's dedicated RCON settings. The controller sends each value only
when the corresponding identifier appears in that operation's saved script. If
the script calls `downloadServerConfig`, both are sent because placeholders live
in the downloaded file, not in the script source. The password remains write-only
in the RCON settings API, but a script that uses `reconPassword` or downloads a
config receives it in its trusted agent runtime. Arbitrary
`server_config` keys cannot override built-in variables or these RCON aliases.

When `downloadServerConfig` writes a UTF-8 text file, it expands the case-sensitive
placeholders `{{port}}`, `{{queryPort}}`, `{{ipAddress}}`, `{{maxPlayers}}`,
`{{reconPort}}`, and `{{reconPassword}}`. The first four come from the lifecycle
command's built-in server values: `port` is the server launch port, `queryPort`
is the resolved query port, and `ipAddress` is the assigned agent's IP. The Recon
placeholders come from the dedicated RCON settings. Unknown placeholders and
placeholders for unset values are left unchanged. This template expansion applies only to files
downloaded with `downloadServerConfig`, not to Blockly scripts, command arguments,
archives, or library ZIPs.

Saved Server Configuration values are also expanded from the accepted command's
snapshot. A field such as `Server List Message` is available as
`{{SERVER-LIST-MESSAGE}}`: trim the name, replace whitespace runs with hyphens,
and uppercase it. Exact field names are also accepted. Ambiguous normalized
aliases are not expanded; use the exact field name instead. The six built-in
names always take precedence, including when unset. Strings are inserted as-is;
numbers, booleans, null, arrays, and objects use JSON text. Empty strings remain
unchanged. No format-specific quoting or escaping is applied. Config files and
Server Configuration values are not secret storage.

## Script selection and operation defaults

Dedicated-server commands use only the server record's `install`, `uninstall`,
`play`, `stop`, and `query` JavaScript and corresponding Blockly fields. They never
inherit game/client scripts. Null, empty, or whitespace-only JavaScript uses the
defaults below, unless a meaningful server workspace lacks generated JavaScript;
that remains an error. Executable, GameDig type, query port, and install archive
fallbacks to the linked game remain unchanged; this isolates scripts, not assets.

There is no migration, automatic copying, or stored-data rewrite. If a deployment
relied on inheritance, an administrator must review and explicitly save the
relevant dedicated-server script/workspace in the server record, not blindly copy
client scripts. Already accepted commands keep their original payload snapshots;
later record changes do not rewrite queued work.

SteamCMD is not provisioned by the agent. Set `--steamcmd-path` or
`AGENT_STEAMCMD_PATH` to an absolute, locally installed executable path; on
Windows it must be an `.exe`. Install the appropriate dependencies and ensure
the unprivileged agent account can run it with the sanitized worker environment.
Only anonymous login is supported. SteamCMD and the script share the existing
60-minute install timeout, job concurrency, and process ownership limits. Install trees
are dedicated per server, but concurrent jobs may still share the configured
SteamCMD installation and its writable state. Native Windows and real Steam
server compatibility require deployment testing; Windows descendant cleanup
retains the limitations described in [platform behavior](#platform-behavior).

- **Install:** when `steam_app_id` is present, runs the administrator-configured
  SteamCMD executable directly with `+force_install_dir installPath +login anonymous
  +app_update APPID validate +quit`, then runs the saved install script if present.
  A missing path or failed SteamCMD fails the install before the script runs.
  Otherwise, a supplied archive is verified with SHA-256 and downloaded to
  `packageFile`. Without an Install script the agent extracts the ZIP into
  `installPath`; a saved script may also install without an archive. Success
  records the installation and reports `isInstalled: true`, `installStatus: idle`.
- **Start:** runs `play_script`, or launches `executable` without arguments when
  no script exists. Exactly one managed foreground process must be launched.
- **Stop:** runs the optional stop script, then attempts to terminate the locally
  owned process tree, even if that script fails. Stopped status uses backend-level
  termination confirmation, not proof that all Windows descendants are gone (see
  [platform behavior](#platform-behavior)). A supplied remote PID is not trusted.
- **Uninstall:** runs the optional uninstall script, then removes the install
  tree and installed-state record on success. Stop a managed server first.

Use `await` for asynchronous helpers. Without it, a script can report completion
before its work finishes. A start script must use `run` or
`runCommand(command, cwd, { detached: true })` to create the tracked process;
`runInstaller` waits for exit and does not track a server. The `detached` option
does not detach the server from agent ownership. For example:

```javascript
await runCommand('chmod +x ./server', installPath);
await run('./server', { '--port': String(port) });
```

## Downloads and bounds

Only same-origin configured-controller `/uploads/games/` or `/uploads/servers/`
URLs are accepted. Downloads send no agent token and never follow redirects.
Archive installs require a matching SHA-256 checksum. ZIP is the only supported archive
format, including single-disk ZIP64; encrypted, multi-disk, special-file,
duplicate-path, and traversal entries are rejected. Limits: 15 GiB archive/download,
15 GiB per expanded entry, 30 GiB total expanded bytes, including alias copies.
There is no fixed entry-count limit; central-directory metadata is capped at
16 MiB to bound the in-memory manifest. Alias target payloads are capped at 64 KiB.
Downloads stream to a temporary file with incremental SHA-256 verification and
are renamed into place only after success. Failed downloads remove the temporary
file and preserve an existing package. Downloads use validated 16 MiB HTTP Range
responses so Bun on Windows never retains one multi-gigabyte HTTP response.
The controller's standard static upload service supports ranges; proxies must
preserve them. Servers that ignore ranges remain supported up to the previous
256 MiB limit; larger responses fail explicitly instead of risking memory
exhaustion. Range offsets, lengths, total size, and available file validators are
checked, and the complete install still requires a matching SHA-256 checksum.
ZIP payloads stream in bounded chunks,
first validating every payload without destination writes, then extracting.
This two-pass preflight adds disk I/O but keeps malformed later entries from
partially overwriting an installation. Keep enough disk space for both the
downloaded archive and extracted files; streaming does not remove disk budgets.
Forced worker termination or a process crash can leave a partial `.download`
file; it is never used as an installation or resumed automatically. Remove
confirmed stale partial files only while the agent is stopped.
Unix symlink entries are accepted only as file aliases: their payload must be a
strict UTF-8 basename naming a direct regular-file entry in the same archive
directory. Aliases become independent regular-file copies; no filesystem symlinks
are created. Absolute or escaping targets, missing targets, alias chains, cycles,
and directory targets are rejected. Filesystem helpers
reject paths outside the selected install or Windows profile root and existing symlink components. These
checks are safety guards, not protection against malicious administrator JS or
concurrent hostile filesystem mutation.

Extraction is built in (stored/deflated ZIP entries); no system `unzip` is needed.
Download requests time out after 30 minutes. Upload URLs must have the same
origin as the configured controller, so configure the controller's
`AGENT_ACCESS_URL` accordingly; another hostname or port is rejected even if it
points to the same machine.
Download rejection logs identify origin mismatches (showing the received and
expected origins), invalid upload paths, and forbidden URL components without
printing credentials, query strings, or fragments. Saved Download Config block
URLs must also match the controller origin; changing `AGENT_ACCESS_URL` does not
rewrite saved scripts.

**Download File** resolves a library ZIP from the server's attachments at command
dispatch, downloads it from the controller, and writes it using its original ZIP
filename. Use **Extract Archive** to unpack it. Library downloads use the same
streaming and size limits as other controller downloads. A file-based Install
script skips the game archive unless a dedicated server archive is configured.

Install commands have a 60-minute deadline, including download, extraction, and
saved scripts. Other lifecycle scripts retain their ten-minute deadline.
Worker output is drained continuously,
logged in chunks of at most 4,000 characters with server/job/operation/stream
context, and capped at 1 MiB per worker. Successful script completion and a live
managed process after a brief startup-failure check establish process liveness,
not endpoint readiness. The controller retains the reported PID in `starting`
while checking a configured GameDig endpoint; see below. Without a GameDig type,
`running` means only process-alive, with endpoint health unverified. Exits report
stopped. Command expiry gates
admission only; accepted queued work remains authorized until completion or restart.
Authenticated status reports are persisted separately from execution and retried
in per-server FIFO order, with exponential backoff capped at 30 seconds. Delivery
continues after offline startup/authentication recovery without rerunning scripts.
Installation transitions are not coalesced, preserving controller autoStart effects.
Transient failures, including HTTP 401, retain reports for retry. HTTP 403/404,
explicit reassignment responses, or a replaced agent identity retire undeliverable
reports instead; only the latest 256 retirement metadata records are retained.
Pending-report budgets can reject new commands rather than discard transitions.
Report delivery is not exactly-once: a lost HTTP response can cause a retry after
the controller already applied the transition.

Local installed state lives in the new journal, not legacy `installed.json`.
Restart reconciliation uses only the latest command per controller/agent/server,
reports interrupted work as failed/stopped, and downgrades retained run reports
to stopped in their existing FIFO positions. It never reexecutes scripts or
adopts old PIDs. Durable status delivery and remote log delivery are separate
outboxes with different retention rules.

## Endpoint readiness

When a GameDig type is configured (server override or linked-game fallback), the
controller requires a successful fresh query before promoting to `running`,
broadcasting `server:ready`, or returning `200` from get-or-start. An agent's
process-alive report alone is insufficient. Existing running endpoints are freshly
rechecked for get-or-start. An admitted pending check returns `202`; a recheck
deferred by backoff/capacity without pending work returns `503` with
`Retry-After: 1`. Retry that request rather than waiting for an unscheduled ready
event. Readiness verifies the stored endpoint, not that its responder owns the
reported PID, and is not continuous health monitoring after promotion.

Queries use only the assigned agent's stored IP and resolved GameDig type/query
port. Request host overrides and GameDig's returned connect address do not select
the target. Readiness bypasses the positive query cache; ordinary diagnostic
queries keep their existing caching and access policy.

The controller checks at most four endpoints concurrently and admits at most 64
pending readiness attempts, including transitions from verified to pending.
The in-memory verified cache retains at most 256 entries. A server has at most
one physical query in flight and a one-second backoff after completion, including
across PID/configuration generations and cancellation; the coordinator scans every 500 ms.
Each probe makes one GameDig attempt with a one-second socket timeout and an
attempt timeout capped at 2.5 seconds or the remaining startup budget.
`SERVER_STARTING_TIMEOUT_MS` (default 120000) bounds a startup attempt. The
controller persists its attempt UUID and absolute deadline in its private
`server_readiness` table. API restarts, PID/configuration changes, heartbeats,
and repeated polls do not renew that deadline. Existing running endpoints are
rechecked after restart; a legacy `starting` row without a durable attempt fails
closed into managed stop instead of receiving a fresh startup window. Successful
promotion atomically clears only the matching durable attempt.

Timeout or startup-admission capacity exhaustion requests an authenticated managed
**stop**. Client-driven revalidation capacity exhaustion does not stop an otherwise
healthy running server. The controller retains the durable unfinished attempt,
`stopping`, and the PID until authenticated agent confirmation of `stopped`;
dispatch failure or a lost acknowledgment does not establish process death.
Get-or-start waits rather than launching a duplicate or failing over while
execution is uncertain. Agent-owned processes continue occupying agent capacity
until termination is confirmed.

Readiness obeys `GAMEDIG_SSRF_DENY_PRIVATE`, whose global default remains `true`.
There is no automatic LAN bypass. For an administrator-approved trusted LAN,
explicitly set `GAMEDIG_SSRF_DENY_PRIVATE=false` in **the controller's** `server/.env`
and restart the controller. This relaxes the existing GameDig private-address
policy, including diagnostic queries, not just readiness. Check the actual query
listener, query port, firewall, and dedicated-server launch arguments before
interpreting a timeout as a crashed process. See [OpenTTD troubleshooting](README.md#troubleshooting).
