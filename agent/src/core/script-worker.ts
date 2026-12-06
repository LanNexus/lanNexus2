import { spawn, type ChildProcess } from 'node:child_process';
import { createFileRuntime, downloadLibraryZip, downloadUpload, extractZip, resolveScriptPath } from './script-runtime';
import { hasMeaningfulBlockly, type ExecutionCommand } from './lifecycle-commands';
import { createConfigValueGetter } from './script-config';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { terminateWindowsProcessTree } from './platform';
import { joinLinkRuntime } from './join-link-runtime';

interface WorkerInput { command: ExecutionCommand; root: string; controller: string; ip: string; userProfile?: string; steamcmdPath?: string }
const input = JSON.parse(await Bun.stdin.text()) as WorkerInput | { joinScript: string; root: string };
if ('joinScript' in input) {
  process.on('disconnect', () => {
    if (process.platform === 'win32') process.exit(1);
    try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(1); }
  });
  try {
    const runtime = joinLinkRuntime(input.root);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const link = await new AsyncFunction(...Object.keys(runtime), input.joinScript)(...Object.values(runtime));
    await new Promise<void>((resolve, reject) => {
      if (!process.send) return reject(new Error('Worker requires IPC'));
      process.send({ type: 'join-link', link }, error => error ? reject(error) : resolve());
    });
    process.exit(0);
  } catch {
    process.exit(1);
  }
}
const { command, root, controller } = input;
const send = (value: unknown) => process.send?.(value);
const children = new Set<ChildProcess>();
let managed: ChildProcess | null = null;
let managedPid: number | undefined;
let ready = false;
let managedExited = false;
const hasLiveManagedProcess = () => managed !== null && children.has(managed) &&
  managed.exitCode === null && managed.signalCode === null;
// A detached worker must not leave unmanaged game processes behind if its
// credential-bearing parent crashes or loses the IPC ownership channel.
process.on('disconnect', () => {
  if (process.platform === 'win32') {
    if (managedPid && hasLiveManagedProcess()) {
      try { terminateWindowsProcessTree(managedPid); }
      catch (error) { console.error('Cannot confirm Windows server process-tree termination', error); }
    }
    process.exit(1); return;
  }
  try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(1); }
});

// Raw launch strings support quoted argv, not shell expansion. Object values
// remain single arguments; runCommand is the explicit shell execution helper.
function splitArgs(text: string): string[] {
  const result: string[] = []; let current = '', quote = '', active = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === '\\' && quote !== "'" && i + 1 < text.length && /[\s\\"']/.test(text[i + 1]!)) { current += text[++i]; active = true; }
    else if (char === quote) { quote = ''; active = true; }
    else if (!quote && (char === '"' || char === "'")) { quote = char; active = true; }
    else if (!quote && /\s/.test(char)) { if (active) result.push(current); current = ''; active = false; }
    else { current += char; active = true; }
  }
  if (quote) throw new Error('Unclosed launch argument quote');
  if (active) result.push(current);
  return result;
}

function quoteWindowsArgument(value: string): string {
  if (value && !/[\s"]/.test(value)) return value;
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

async function launch(executable: string, args: string[], cwd: string, manage: boolean, shell = false, consoleWindow?: boolean, env = process.env): Promise<void> {
  if (consoleWindow !== undefined && typeof consoleWindow !== 'boolean') throw new Error('consoleWindow must be a boolean');
  if (consoleWindow) throw new Error('consoleWindow is unsupported; command output is captured by the agent');
  if (process.platform === 'win32' && !/\.exe$/i.test(executable)) throw new Error('Direct Windows launch requires an .exe; use runCommand for shell scripts');
  if (manage && managed) throw new Error('Only one managed server process is supported');
  const child = spawn(executable, args,
    { cwd, env, windowsVerbatimArguments: process.platform === 'win32' && shell,
      windowsHide: process.platform === 'win32', stdio: ['ignore', 'inherit', 'inherit'] });
  children.add(child);
  const spawned = new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => { children.delete(child); resolve(code); }));
  const pid = (await spawned, child.pid);
  if (manage) {
    managed = child;
    managedPid = pid;
    void exited.then(code => {
      managedExited = true;
      if (ready) { send({ type: 'process-exit', code }); process.exit(code === 0 ? 0 : 1); }
    });
  } else {
    const code = await exited;
    if (code !== 0) throw new Error(`Process exited with code ${code}`);
  }
}

try {
  const fields: Record<string, unknown> = command.input;
  const unsupported = (name: string) => () => { throw new Error(`${name} is unsupported on this agent (${process.platform})`); };
  const path = async (...parts: string[]) => (await resolveScriptPath(root, input.userProfile, ...parts)).target;
  const runtimeString = (value: unknown) => value == null ? '' : String(value);
  const templateValue = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
  const reconPort = runtimeString(fields.recon_port);
  const reconPassword = runtimeString(fields.recon_password);
  const config = fields.server_config;
  const configEntries = config !== null && typeof config === 'object' && !Array.isArray(config)
    ? Object.entries(config).filter(([key]) => key.trim() !== '' && !/[{}\r\n]/.test(key)) : [];
  const aliases = configEntries.map(([key]) => key.trim().replace(/\s+/g, '-').toUpperCase());
  const configTemplateValues = Object.fromEntries(configEntries.flatMap(([key, value], index) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const alias = aliases[index]!;
    return aliases.indexOf(alias) === aliases.lastIndexOf(alias) && !configEntries.some(([name]) => name === alias && name !== key)
      ? [[key, text], [alias, text]] : [[key, text]];
  }));
  const runtime = {
    ...createFileRuntime(root, controller, input.userProfile, {
      ...configTemplateValues,
      port: templateValue(fields.server_port),
      queryPort: templateValue(fields.query_port),
      ipAddress: runtimeString(input.ip),
      maxPlayers: templateValue(fields.max_players),
      reconPort: templateValue(reconPort),
      reconPassword: templateValue(reconPassword),
    }),
    downloadLibraryFile: async (id: string, directory = '') => {
      const file = command.input.library_files?.find(file => String(file.id) === id);
      if (!file) throw new Error(`Library file ${id} is not attached to this server; check the Download File block`);
      if (!/^[^/\\\x00-\x1f]+\.zip$/i.test(file.originalFilename)) {
        throw new Error('Invalid library ZIP filename');
      }
      await downloadLibraryZip(controller, file.downloadUrl, await path(directory, file.originalFilename));
    },
    getConfigValue: createConfigValueGetter(fields.server_config),
    run: async (exe: string, params: string | string[] | Record<string, string> = {}, options?: { consoleWindow?: boolean }) => {
      const args = typeof params === 'string' ? splitArgs(params) : Array.isArray(params) ? params
        : Object.entries(params).flatMap(([key, value]) => value === '' ? [key] : [key, String(value)]);
      const executablePath = await path(exe);
      if (process.platform === 'win32') {
        if (!/\.exe$/i.test(executablePath)) throw new Error('Windows run requires an .exe; use runCommand for shell scripts');
        const env = { ...process.env };
        // Delayed expansion inserts quoted argv after cmd parses shell operators,
        // so argument values cannot become commands or expand environment variables.
        const shellCommand = [executablePath, ...args].map((value, index) => {
          const key = `LANNEXUS_RUN_ARG_${index}`;
          env[key] = quoteWindowsArgument(value);
          return `!${key}!`;
        }).join(' ');
        await launch(join(process.env.SystemRoot!, 'System32', 'cmd.exe'),
          ['/d', '/v:on', '/s', '/c', `"${shellCommand}"`], root, command.operation === 'start', true, options?.consoleWindow, env);
      } else {
        try {
          await launch(executablePath, args, root, command.operation === 'start', false, options?.consoleWindow);
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOEXEC') {
            throw new Error(`Cannot run "${exe}": invalid executable format. Shell scripts need a shebang naming an installed interpreter.`, { cause: error });
          }
          throw error;
        }
      }
    },
    runCommand: async (text: string, cwd = '', options?: { detached?: boolean; newWindow?: boolean; consoleWindow?: boolean }) => {
      const shell = process.platform === 'win32' ? join(process.env.SystemRoot!, 'System32', 'cmd.exe') : '/bin/sh';
      await launch(shell, process.platform === 'win32' ? ['/d', '/s', '/c', `"${text}"`] : ['-c', text], await path(cwd), command.operation === 'start' && options?.detached === true, true, options?.consoleWindow);
    },
    runInstaller: async (p: string, n: string, args: Array<string | Record<string, string>>) => launch(await path(p, n), args.flatMap(arg => typeof arg === 'string' ? [arg] : Object.entries(arg).flatMap(([key, value]) => value === '' ? [key] : [key, String(value)])), root, false),
    updateRegistry: unsupported('updateRegistry'), editRegistry: unsupported('editRegistry'), deleteRegistry: unsupported('deleteRegistry'),
    getOrStartServer: unsupported('getOrStartServer'),
    log: (...args: unknown[]) => console.log(...args),
    executable: fields.executable ?? '', username: fields.username ?? '', port: runtimeString(fields.server_port),
    maxPlayers: runtimeString(fields.max_players), ipAddress: runtimeString(input.ip), id: (fields as Record<string, unknown>).game_id ?? '',
    name: (fields as Record<string, unknown>).game_name ?? '', installPath: root, gameType: (fields as Record<string, unknown>).game_type ?? '', gameKey: '',
    queryPort: runtimeString(fields.query_port), packageFile: `${root}/.package.zip`, packageLocation: root,
    gameServerIp: input.ip, gameServerPort: fields.server_port ?? '',
    reconPort, reconPassword,
  };
  const key = command.operation === 'start' ? 'play_script' : `${command.operation}_script`;
  const script = fields[key];
  const hasScript = typeof script === 'string' && Boolean(script.trim());
  const blocklyKey = command.operation === 'start' ? 'play_blockly' : `${command.operation}_blockly`;
  const workspace = (fields as Record<string, unknown>)[blocklyKey];
  if (!hasScript && hasMeaningfulBlockly(workspace)) {
    throw new Error('Saved Blockly workspace has no generated JavaScript; save the script again');
  }
  if (command.operation === 'install') {
    if (typeof fields.steam_app_id === 'string') {
      if (!input.steamcmdPath) throw new Error('SteamCMD path is required for Steam installs; configure --steamcmd-path or AGENT_STEAMCMD_PATH');
      await rm(await path(runtime.packageFile), { force: true });
      try {
        await launch(input.steamcmdPath, ['+force_install_dir', root, '+login', 'anonymous', '+app_update', fields.steam_app_id, 'validate', '+quit'], root, false);
      } catch (error) {
        throw new Error(`SteamCMD failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (typeof fields.archive === 'string') {
      if (typeof fields.archive_checksum !== 'string' || !/^[a-f\d]{64}$/i.test(fields.archive_checksum)) throw new Error('Install requires SHA-256 archive checksum');
      await downloadUpload(controller, fields.archive, runtime.packageFile, fields.archive_checksum);
      if (!hasScript) await extractZip(root, runtime.packageFile, root);
    } else {
      if (!hasScript) throw new Error('Install requires an archive or an Install script');
      await rm(await path(runtime.packageFile), { force: true });
    }
  }
  if (hasScript) {
    // Administrator code runs ONLY here, never in the credential-bearing parent.
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    await new AsyncFunction(...Object.keys(runtime), script)(...Object.values(runtime));
  } else if (command.operation === 'start') {
    if (typeof fields.executable !== 'string' || !fields.executable) throw new Error('No start script or executable');
    await runtime.run(fields.executable);
  } else if (command.operation === 'uninstall') {
    // Parent removes the dedicated install tree after worker success.
  }
  if (command.operation === 'start' && !managed) throw new Error('Start script did not spawn a managed process');
  if (managed) {
    // Give immediate process failures an event-loop turn before declaring ready.
    // This is a spawn/liveness gate, not an application-level health probe.
    await Bun.sleep(100);
    if (managedExited || !children.has(managed)) throw new Error('Managed process exited before script completed');
    ready = true;
  }
  send({ type: 'complete', pid: managedPid });
  if (!managed) process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  send({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
  if (!(process.platform === 'win32' && hasLiveManagedProcess())) {
    // The parent terminates this worker's owned process tree.
    process.exit(1);
  }
}
