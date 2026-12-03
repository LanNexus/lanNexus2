import { constants } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

// Match the desktop client's pinned portable release.
const VERSION = '1.4.4';
const URL = `https://github.com/Open-Wine-Components/umu-launcher/releases/download/${VERSION}/umu-launcher-${VERSION}-zipapp.tar`;
const SHA256 = 'eb590691841f7fad3fc3ad8fd5db4ccb87849fe7948e62b28ece7a4ee48cc851';
const MAX_ARCHIVE_BYTES = 1024 * 1024;

async function isExecutable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function downloadLauncher(): Promise<Blob> {
  const response = await fetch(URL, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Download failed (HTTP ${response.status})`);
  }
  const bytes = new Uint8Array(MAX_ARCHIVE_BYTES);
  const reader = response.body.getReader();
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.byteLength) throw new Error('Download exceeds the size limit');
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  const archive = bytes.subarray(0, length);
  if (new Bun.CryptoHasher('sha256').update(archive).digest('hex') !== SHA256) {
    throw new Error('Downloaded archive failed its SHA-256 check');
  }
  const launcher = (await new Bun.Archive(archive).files('umu/umu-run')).get('umu/umu-run');
  if (!launcher) throw new Error('Downloaded archive does not contain umu-run');
  return launcher;
}

export async function ensureUmuLauncher(directory: string, accountHome?: string): Promise<string> {
  const path = (process.env.PATH ?? '').split(':').filter(entry => isAbsolute(entry));
  const installedDirectories = [...path, '/usr/bin', '/usr/local/bin', '/var/lib/flatpak/exports/bin'];
  if (accountHome) installedDirectories.push(join(accountHome, '.local/bin'), join(accountHome, '.nix-profile/bin'));
  for (const bin of new Set(installedDirectories)) {
    const candidate = join(bin, 'umu-run');
    if (await isExecutable(candidate)) return candidate;
  }

  const target = join(directory, `umu-run-${VERSION}`);
  if (await isExecutable(target)) return target;
  if (accountHome) {
    const clientLauncher = join(accountHome, '.local/share/lannexus/umu/umu-run');
    if (await isExecutable(clientLauncher)) return clientLauncher;
  }

  try {
    console.log(`Downloading portable umu-run ${VERSION}`);
    const launcher = await downloadLauncher();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(join(directory, '.download-'));
    try {
      const executable = join(staging, 'umu-run');
      await Bun.write(executable, launcher);
      await chmod(executable, 0o700);
      // Publish an executable in one rename, even if another worker is provisioning it too.
      await rename(executable, target);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    return target;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot provision umu-run: ${message}. Check network access or install umu-launcher on the agent host.`, { cause: error });
  }
}
