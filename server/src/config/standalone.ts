import { rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';

export let bundledAssetsRoot: string | undefined;

export async function startStandalone(resources: string): Promise<void> {
  const executableRoot = path.dirname(process.execPath);
  const envFile = Bun.file(path.join(executableRoot, '.env'));
  if (await envFile.exists()) {
    for (const [key, value] of Object.entries(parseEnv(await envFile.text()))) {
      process.env[key] ??= value;
    }
  }
  process.env.LAN_NEXUS_ROOT ??= executableRoot;

  // Express and Drizzle use their usual filesystem adapters against a private
  // directory containing only the immutable files embedded in this build.
  const assetsRoot = await mkdtemp(path.join(tmpdir(), 'lannexus-server-'));
  process.once('exit', () => {
    try {
      rmSync(assetsRoot, { recursive: true, force: true });
    } catch (error) {
      console.warn('Could not remove temporary server assets:', error);
    }
  });
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));

  await new Bun.Archive(Bun.file(resources)).extract(assetsRoot);
  bundledAssetsRoot = assetsRoot;
  await import('../server');
}
