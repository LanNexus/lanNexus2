import { zipSync } from 'fflate';

export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);
export const JPG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
export const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01]);
export const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]);

/**
 * A valid lanNexus2 export manifest with sensible defaults. Overrides are
 * shallow-merged, so passing `{ id: 'x' }` replaces the default id.
 */
export function makeManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'game-1',
    name: 'Test Game',
    type: 'fps',
    status: 'Published',
    description: 'A test game description',
    needsKey: false,
    icon: 'images/icon.png',
    logo: null,
    headerImage: null,
    imageCard: null,
    heroImage: null,
    executable: null,
    executables: [],
    steamAppId: null,
    rawgId: null,
    steamGridDbId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function manifestJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(makeManifest(overrides), null, 2);
}

/** Create an in-memory zip from a map of entry name to string or bytes. */
export function makeZip(entries: Record<string, Uint8Array | string>): Uint8Array {
  const data: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(entries)) {
    data[name] = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  }
  return zipSync(data);
}

/**
 * Create a game export zip containing a manifest.json and any number of
 * `images/<name>` entries.
 */
export function makeGameZip(
  overrides: Record<string, unknown> = {},
  images: Record<string, Uint8Array> = {},
): Uint8Array {
  const entries: Record<string, Uint8Array | string> = {
    'manifest.json': manifestJson(overrides),
  };
  for (const [name, bytes] of Object.entries(images)) {
    entries[`images/${name}`] = bytes;
  }
  return makeZip(entries);
}

/**
 * A valid lanNexus2 server export manifest with sensible defaults. The id is
 * an integer, matching what the main server writes.
 */
export function makeServerManifest(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 1,
    name: 'Test Server',
    gameId: 'game-1',
    game_name: 'Test Game',
    nameAuto: false,
    agentId: null,
    archive: '/uploads/servers/archives/abc.zip',
    archiveChecksum: null,
    archive_filename: 'archive/server-archive.zip',
    executable: null,
    gamedigType: 'valve',
    queryPort: 27015,
    serverPort: 27015,
    maxPlayers: 24,
    serverConfig: null,
    status: 'stopped',
    installStatus: 'idle',
    isInstalled: false,
    pid: null,
    currentPlayers: null,
    autoStart: false,
    install: null,
    uninstall: null,
    play: null,
    stop: null,
    query: null,
    installBlockly: null,
    uninstallBlockly: null,
    playBlockly: null,
    stopBlockly: null,
    queryBlockly: null,
    configs: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function serverManifestJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(makeServerManifest(overrides), null, 2);
}

/**
 * Create a server export zip containing game-server.json plus any extra
 * entries (e.g. `archive/server-archive.zip`, `configs/server.cfg`).
 */
export function makeServerZip(
  overrides: Record<string, unknown> = {},
  entries: Record<string, Uint8Array | string> = {},
): Uint8Array {
  return makeZip({ 'game-server.json': serverManifestJson(overrides), ...entries });
}
