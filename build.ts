import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

const root = import.meta.dir;
const outputDir = path.join(root, 'dist');
const clientDir = path.join(root, 'client');
const serverDir = path.join(root, 'server');
const executableName = process.platform === 'win32' ? 'lanNexus2.exe' : 'lanNexus2';

function run(args: string[], cwd: string): void {
  const result = Bun.spawnSync({
    cmd: [process.execPath, ...args],
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
  });

  if (result.exitCode !== 0) {
    throw new Error(`Command failed (${result.exitCode}): bun ${args.join(' ')}`);
  }
}

await mkdir(outputDir, { recursive: true });

console.log('Building web client...');
run(['--bun', 'run', 'build'], clientDir);

const clientDist = path.join(clientDir, 'dist');
const migrations = path.join(serverDir, 'src', 'db', 'migrations');
const resources: Record<string, Uint8Array> = {
  'branding/logo.svg': await Bun.file(path.join(clientDir, 'src', 'assets', 'logo.svg')).bytes(),
  'src/db/migrations/meta/_journal.json': await Bun.file(path.join(migrations, 'meta', '_journal.json')).bytes(),
};
for (const file of new Bun.Glob('**/*').scanSync({ cwd: clientDist, onlyFiles: true })) {
  resources[`client/${file.split(path.sep).join('/')}`] = await Bun.file(path.join(clientDist, file)).bytes();
}
for (const file of new Bun.Glob('*.sql').scanSync({ cwd: migrations, onlyFiles: true })) {
  resources[`src/db/migrations/${file}`] = await Bun.file(path.join(migrations, file)).bytes();
}

const stagingParent = path.join(serverDir, 'tmp');
await mkdir(stagingParent, { recursive: true });
const staging = await mkdtemp(path.join(stagingParent, 'standalone-build-'));
try {
  await Bun.Archive.write(path.join(staging, 'resources.tar.gz'), resources, { compress: 'gzip' });
  const entry = path.join(staging, 'entry.ts');
  await Bun.write(entry, `
import resources from './resources.tar.gz' with { type: 'file' };
import { startStandalone } from '../../src/config/standalone';
await startStandalone(resources);
`);

  console.log('Compiling Bun server with embedded resources...');
  run([
    'build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig',
    entry, '--outfile', path.join(outputDir, executableName),
  ], serverDir);
} finally {
  await rm(staging, { recursive: true, force: true });
}

console.log(`Build complete: ${path.join(outputDir, executableName)}`);
