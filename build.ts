import { chmod, cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = import.meta.dir;
const outputDir = path.join(root, 'dist');
const clientDir = path.join(root, 'client');
const serverDir = path.join(root, 'server');
const executableName = process.platform === 'win32' ? 'lanNexus2.exe' : 'lanNexus2';

function run(command: string, args: string[], cwd: string): void {
  const result = Bun.spawnSync({
    cmd: [command, ...args],
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
  });

  if (result.exitCode !== 0) {
    throw new Error(`Command failed (${result.exitCode}): ${command} ${args.join(' ')}`);
  }
}

await mkdir(outputDir, { recursive: true });

console.log('Building web client...');
run('npm', ['run', 'build'], clientDir);

console.log('Compiling Bun server...');
run('bun', ['build', '--compile', 'src/server.ts', '--outfile', path.join(outputDir, executableName)], serverDir);

await cp(path.join(clientDir, 'dist'), path.join(outputDir, 'client'), { recursive: true });
await cp(path.join(serverDir, 'src', 'db', 'migrations'), path.join(outputDir, 'src', 'db', 'migrations'), { recursive: true });
await mkdir(path.join(outputDir, 'branding'), { recursive: true });
await cp(path.join(clientDir, 'src', 'assets', 'logo.svg'), path.join(outputDir, 'branding', 'logo.svg'));

if (process.platform === 'win32') {
  await writeFile(
    path.join(outputDir, 'run.ps1'),
    [
      '$env:LAN_NEXUS_ROOT = $PSScriptRoot',
      'Push-Location $PSScriptRoot',
      `& (Join-Path $PSScriptRoot '${executableName}')`,
      '$exitCode = $LASTEXITCODE',
      'Pop-Location',
      'exit $exitCode',
      '',
    ].join('\n'),
  );
} else {
  const launcherPath = path.join(outputDir, 'run.sh');
  await writeFile(
    launcherPath,
    [
      '#!/bin/sh',
      'SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
      'export LAN_NEXUS_ROOT="$SCRIPT_DIR"',
      'cd "$SCRIPT_DIR"',
      `exec "$SCRIPT_DIR/${executableName}"`,
      '',
    ].join('\n'),
  );
  await chmod(launcherPath, 0o755);
}

console.log(`Build complete: ${outputDir}`);
