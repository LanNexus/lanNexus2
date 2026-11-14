import { spawn, type ChildProcess } from 'node:child_process';
import { confinedPath, createFileRuntime, downloadUpload, extractZip } from './script-runtime';
import { hasMeaningfulBlockly, type ExecutionCommand } from './lifecycle-commands';
import { createConfigValueGetter } from './script-config';
import { connect } from 'node:net';
import { join } from 'node:path';
import { windowsHelper } from './platform';

interface WorkerInput { command: ExecutionCommand; root: string; controller: string; ip: string }
const input = JSON.parse(await Bun.stdin.text()) as WorkerInput;
const { command, root, controller } = input;
const events = process.platform === 'win32' ? connect(process.env.LANNEXUS_EVENT_PIPE!) : undefined;
if (events) {
  await new Promise<void>((resolve, reject) => { events.once('connect', resolve); events.once('error', reject); });
  events.on('error', () => process.exit(1));
  events.on('close', () => process.exit(1));
  delete process.env.LANNEXUS_EVENT_PIPE;
}
const send = (value: unknown) => events ? events.write(JSON.stringify(value) + '\n') : process.send?.(value);
const children = new Set<ChildProcess>();
let managed: ChildProcess | null = null;
let managedPid: number | undefined;
let ready = false;
let managedExited = false;
// A detached worker must not leave unmanaged game processes behind if its
// credential-bearing parent crashes or loses the IPC ownership channel.
process.on('disconnect', () => {
  if (process.platform === 'win32') { process.exit(1); return; }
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

function consolePid(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let text = '';
    const cleanup = () => {
      child.stdout?.off('data', data);
      child.stdout?.off('end', ended);
      child.stdout?.off('error', failed);
      child.off('error', failed);
      child.off('close', exited);
    };
    const failed = (error: Error) => { cleanup(); reject(error); };
    const exited = (code: number | null) => failed(new Error(`Windows console launcher exited before reporting its PID (code ${code}); rebuild the native helper if outdated`));
    const ended = () => exited(child.exitCode);
    const data = (chunk: Buffer) => {
      text += chunk.toString('utf8');
      if (text.length > 32 || (text.includes('\n') && !/^[1-9]\d*\r?\n$/.test(text))) {
        failed(new Error('Invalid Windows console launcher PID report'));
      } else if (text.endsWith('\n')) {
        const pid = Number(text.trim());
        if (!Number.isSafeInteger(pid) || pid > 0xffffffff) { failed(new Error('Invalid Windows console launcher PID')); return; }
        cleanup(); resolve(pid);
      }
    };
    child.stdout?.on('data', data);
    child.stdout?.once('end', ended);
    child.stdout?.once('error', failed);
    child.once('error', failed);
    child.once('close', exited);
  });
}

async function launch(executable: string, args: string[], cwd: string, manage: boolean, shell = false, consoleWindow?: boolean): Promise<void> {
  if (consoleWindow !== undefined && typeof consoleWindow !== 'boolean') throw new Error('consoleWindow must be a boolean');
  consoleWindow = consoleWindow ?? (process.platform === 'win32' && manage);
  if (consoleWindow && process.platform !== 'win32') throw new Error('consoleWindow requires a Windows agent');
  if (process.platform === 'win32' && !/\.exe$/i.test(executable)) throw new Error('Direct Windows launch requires an .exe; use runCommand for shell scripts');
  if (manage && managed) throw new Error('Only one managed server process is supported');
  if (consoleWindow) console.log('Windows console launch enabled; executable output goes to the console, not agent logs');
  const consoleArgs = shell ? ['--console-shell', executable, args[args.length - 1]!] : ['--console', executable, ...args];
  const child = spawn(consoleWindow ? windowsHelper : executable, consoleWindow ? consoleArgs : args,
    { cwd, env: process.env, windowsVerbatimArguments: process.platform === 'win32' && shell && !consoleWindow,
      windowsHide: consoleWindow, stdio: ['ignore', consoleWindow ? 'pipe' : 'inherit', 'inherit'] });
  children.add(child);
  const spawned = new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => { children.delete(child); resolve(code); }));
  const pid = consoleWindow ? (await Promise.all([spawned, consolePid(child)]))[1] : (await spawned, child.pid);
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
  const runtime = {
    ...createFileRuntime(root, controller),
    getConfigValue: createConfigValueGetter(fields.server_config),
    run: async (exe: string, params: string | Record<string, string> = {}, options?: { consoleWindow?: boolean }) => {
      const args = typeof params === 'string' ? splitArgs(params) : Object.entries(params).flatMap(([key, value]) => value === '' ? [key] : [key, String(value)]);
      await launch(await confinedPath(root, exe), args, root, command.operation === 'start', false, options?.consoleWindow);
    },
    runCommand: async (text: string, cwd = '', options?: { detached?: boolean; newWindow?: boolean; consoleWindow?: boolean }) => {
      const shell = process.platform === 'win32' ? join(process.env.SystemRoot!, 'System32', 'cmd.exe') : '/bin/sh';
      await launch(shell, process.platform === 'win32' ? ['/d', '/s', '/c', `"${text}"`] : ['-c', text], await confinedPath(root, cwd), command.operation === 'start' && options?.detached === true, true, options?.consoleWindow);
    },
    runInstaller: async (p: string, n: string, args: Array<string | Record<string, string>>) => launch(await confinedPath(root, p, n), args.flatMap(arg => typeof arg === 'string' ? [arg] : Object.entries(arg).flatMap(([key, value]) => value === '' ? [key] : [key, String(value)])), root, false),
    updateRegistry: unsupported('updateRegistry'), editRegistry: unsupported('editRegistry'), deleteRegistry: unsupported('deleteRegistry'),
    getOrStartServer: unsupported('getOrStartServer'),
    log: (...args: unknown[]) => console.log(...args),
    executable: fields.executable ?? '', username: fields.username ?? '', port: fields.server_port ?? '',
    maxPlayers: fields.max_players ?? '', ipAddress: input.ip, id: (fields as Record<string, unknown>).game_id ?? '',
    name: (fields as Record<string, unknown>).game_name ?? '', installPath: root, gameType: (fields as Record<string, unknown>).game_type ?? '', gameKey: '',
    queryPort: fields.query_port ?? '', packageFile: `${root}/.package.zip`, packageLocation: root,
    gameServerIp: input.ip, gameServerPort: fields.server_port ?? '',
  };
  const key = command.operation === 'start' ? 'play_script' : `${command.operation}_script`;
  const script = fields[key];
  const blocklyKey = command.operation === 'start' ? 'play_blockly' : `${command.operation}_blockly`;
  const workspace = (fields as Record<string, unknown>)[blocklyKey];
  if ((typeof script !== 'string' || !script.trim()) && hasMeaningfulBlockly(workspace)) {
    throw new Error('Saved Blockly workspace has no generated JavaScript; save the script again');
  }
  if (command.operation === 'install') {
    if (typeof fields.archive !== 'string') throw new Error('Install requires an archive');
    if (typeof fields.archive_checksum !== 'string' || !/^[a-f\d]{64}$/i.test(fields.archive_checksum)) throw new Error('Install requires SHA-256 archive checksum');
    await downloadUpload(controller, fields.archive, runtime.packageFile, fields.archive_checksum);
    if (typeof script !== 'string' || !script.trim()) await extractZip(root, runtime.packageFile, root);
  }
  if (typeof script === 'string' && script.trim()) {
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
  if (!managed) { if (events) events.end(() => process.exit(0)); else process.exit(0); }
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  send({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
  // Parent kills the entire owned process group, including child commands.
  process.exit(1);
}
