import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api/axios';
import type { ServerConfig, ServerDetail } from '../src/api/servers';
import { getServerConfigContent } from '../src/api/servers';
import { useServersStore } from '../src/stores/servers';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function file(serverId: number, id = serverId * 10): ServerConfig {
  return {
    id, serverId, name: `server-${serverId}.cfg`, description: null,
    filename: `${id}.cfg`, url: `/uploads/servers/configs/${id}.cfg`, size: 10,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

function detail(id: number): ServerDetail {
  return {
    id, name: `Server ${id}`, description: null, nameAuto: false, gameId: 'game', agentId: null,
    sourceRepoId: null, sourceServerId: null, archive: null, archiveChecksum: null,
    executable: null, gamedigType: null, queryPort: null, serverPort: null,
    maxPlayers: null, serverConfig: null, serverConfigFields: null,
    status: 'stopped', installStatus: 'idle', isInstalled: false, pid: null,
    currentPlayers: null, autoStart: false, install: null, uninstall: null,
    play: null, stop: null, query: null, installBlockly: null, uninstallBlockly: null,
    playBlockly: null, stopBlockly: null, queryBlockly: null,
    gameName: null, agentName: null, agentIp: null, agentStatus: null,
    game: null, agent: null, configs: [file(id)],
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
}

const originalAdapter = api.defaults.adapter;
let pinia: ReturnType<typeof createPinia>;
let respond: (config: InternalAxiosRequestConfig) => unknown | Promise<unknown>;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  respond = (config) => { throw new Error(`Unexpected request: ${config.method} ${config.url}`); };
  const adapter: AxiosAdapter = async (config) => ({
    data: await respond(config), status: 200, statusText: 'OK', headers: {}, config,
  });
  api.defaults.adapter = adapter;
});

afterEach(() => {
  disposePinia(pinia);
  api.defaults.adapter = originalAdapter;
});

test('conversion retains related server detail and updates the list', async () => {
  const store = useServersStore();
  const imported = { ...detail(1), sourceRepoId: 7, sourceServerId: 'remote' };
  store.current = imported;
  store.servers = [imported];
  respond = request => {
    expect(request.method).toBe('post');
    expect(request.url).toBe('/servers/1/convert');
    const { configs: _configs, game: _game, agent: _agent, ...row } = imported;
    return { ...row, sourceRepoId: null, sourceServerId: null };
  };
  await store.convertServer(1);
  expect(store.current?.sourceRepoId).toBeNull();
  expect(store.current?.configs).toEqual(imported.configs);
  expect(store.servers[0]?.sourceRepoId).toBeNull();
});

test('changing agents replaces the connection details and discards a pending query for the old host', async () => {
  const store = useServersStore();
  const oldAgent = { id: 1, name: 'Old host', ip: '127.0.0.1', status: 'online', apiPort: null };
  const newAgent = { ...oldAgent, id: 2, name: 'New host', ip: '127.0.0.2' };
  store.current = { ...detail(1), agent: oldAgent, agentId: oldAgent.id, isInstalled: true };
  const query = deferred<{ host: string }>();
  respond = (request) => {
    if (request.url?.endsWith('/status')) return query.promise;
    expect(request.method).toBe('patch');
    expect(JSON.parse(request.data)).toEqual({ agentId: newAgent.id });
    const { configs: _configs, game: _game, ...result } = detail(1);
    return { ...result, agent: newAgent, agentId: newAgent.id };
  };

  const reading = store.fetchLiveStatus(1);
  await store.updateServer(1, { agentId: newAgent.id });
  query.resolve({ host: oldAgent.ip });
  await reading;
  expect(store.current?.agent).toEqual(newAgent);
  expect(store.current?.isInstalled).toBe(false);
  expect(store.current?.configs).toEqual([file(1)]);
  expect(store.liveStatus).toBeNull();
});

test('A then B detail reads retain B and its files when A finishes last', async () => {
  const store = useServersStore();
  const a = deferred<ServerDetail>();
  const b = deferred<ServerDetail>();
  respond = (request) => request.url === '/servers/1' ? a.promise : b.promise;
  const readingA = store.fetchServer(1);
  const readingB = store.fetchServer(2);
  b.resolve(detail(2));
  expect(await readingB).toEqual(detail(2));
  expect(store.loading).toBe(false);
  a.resolve(detail(1));
  expect(await readingA).toEqual(detail(1));
  expect(store.current).toEqual(detail(2));
  expect(store.configs).toEqual([file(2)]);
  expect(store.loading).toBe(false);
});

test('stale detail rejection cannot clear existing state or finish the newer loading indicator', async () => {
  const store = useServersStore();
  store.current = detail(2);
  store.configs = [file(2)];
  const a = deferred<ServerDetail>();
  const b = deferred<ServerDetail>();
  respond = (request) => request.url === '/servers/1' ? a.promise : b.promise;
  const readingA = store.fetchServer(1);
  const readingB = store.fetchServer(2);
  a.reject(new Error('old server unavailable'));
  expect(await readingA).toBeNull();
  expect(store.current).toEqual(detail(2));
  expect(store.configs).toEqual([file(2)]);
  expect(store.loading).toBe(true);
  b.resolve(detail(2));
  await readingB;
  expect(store.loading).toBe(false);
});

test('latest detail failure still clears its own detail and files', async () => {
  const store = useServersStore();
  store.current = detail(1);
  store.configs = [file(1)];
  respond = async () => { throw new Error('not found'); };
  expect(await store.fetchServer(2)).toBeNull();
  expect(store.current).toBeNull();
  expect(store.configs).toEqual([]);
  expect(store.loading).toBe(false);
});

test('A rejection after B finishes cannot erase B detail or files', async () => {
  const store = useServersStore();
  const a = deferred<ServerDetail>();
  respond = (request) => request.url === '/servers/1' ? a.promise : detail(2);
  const readingA = store.fetchServer(1);
  await store.fetchServer(2);
  a.reject(new Error('late A failure'));
  expect(await readingA).toBeNull();
  expect(store.current).toEqual(detail(2));
  expect(store.configs).toEqual([file(2)]);
  expect(store.loading).toBe(false);
});

test('clearCurrent invalidates pending detail and independent config commits', async () => {
  const store = useServersStore();
  const server = deferred<ServerDetail>();
  const configs = deferred<ServerConfig[]>();
  respond = (request) => request.url?.endsWith('/configs') ? configs.promise : server.promise;
  const reading = store.fetchServer(1);
  const readingConfigs = store.fetchConfigs(1);
  store.clearCurrent();
  expect(store.loading).toBe(false);
  server.resolve(detail(1));
  configs.resolve([file(1)]);
  await Promise.all([reading, readingConfigs]);
  expect(store.current).toBeNull();
  expect(store.configs).toEqual([]);
});

test('clearConfigs invalidates both pending config sources without cancelling detail', async () => {
  const store = useServersStore();
  const server = deferred<ServerDetail>();
  const configs = deferred<ServerConfig[]>();
  respond = (request) => request.url?.endsWith('/configs') ? configs.promise : server.promise;
  const reading = store.fetchServer(1);
  const readingConfigs = store.fetchConfigs(1);
  store.clearConfigs();
  server.resolve(detail(1));
  configs.resolve([file(1)]);
  await Promise.all([reading, readingConfigs]);
  expect(store.current).toEqual(detail(1));
  expect(store.configs).toEqual([]);
  expect(store.loading).toBe(false);
});

test('independent config read cannot overwrite a newer detail context', async () => {
  const store = useServersStore();
  store.current = detail(1);
  const configs = deferred<ServerConfig[]>();
  respond = (request) => request.url?.endsWith('/configs') ? configs.promise : detail(2);
  const readingConfigs = store.fetchConfigs(1);
  await store.fetchServer(2);
  configs.resolve([file(1)]);
  expect(await readingConfigs).toEqual([file(1)]);
  expect(store.current).toEqual(detail(2));
  expect(store.configs).toEqual([file(2)]);
});

test('config request for another server cannot steal ownership while the new detail is pending', async () => {
  const store = useServersStore();
  store.current = detail(1);
  const server = deferred<ServerDetail>();
  respond = (request) => request.url?.endsWith('/configs') ? [file(1)] : server.promise;
  const reading = store.fetchServer(2);
  await store.fetchConfigs(1);
  expect(store.configs).toEqual([]);
  server.resolve(detail(2));
  await reading;
  expect(store.configs).toEqual([file(2)]);
});

test('newest independent config refresh wins over earlier refresh and embedded detail files', async () => {
  const store = useServersStore();
  const server = deferred<ServerDetail>();
  const oldConfigs = deferred<ServerConfig[]>();
  const newConfigs = deferred<ServerConfig[]>();
  let configReads = 0;
  respond = (request) => request.url?.endsWith('/configs')
    ? (++configReads === 1 ? oldConfigs.promise : newConfigs.promise) : server.promise;
  const reading = store.fetchServer(1);
  const oldRefresh = store.fetchConfigs(1);
  const newRefresh = store.fetchConfigs(1);
  newConfigs.resolve([file(1, 99)]);
  await newRefresh;
  server.resolve(detail(1));
  oldConfigs.resolve([file(1, 98)]);
  await Promise.all([reading, oldRefresh]);
  expect(store.current?.id).toBe(1);
  expect(store.configs).toEqual([file(1, 99)]);
});

test('releasing an old view read cannot cancel a newer view read', async () => {
  const store = useServersStore();
  const a = deferred<ServerDetail>();
  const b = deferred<ServerDetail>();
  respond = (request) => request.url === '/servers/1' ? a.promise : b.promise;
  const readingA = store.fetchServer(1);
  const ownership = store.getDetailReadToken();
  const readingB = store.fetchServer(2);
  store.invalidateDetailReads(ownership);
  expect(store.loading).toBe(true);
  b.resolve(detail(2));
  a.resolve(detail(1));
  await Promise.all([readingA, readingB]);
  expect(store.current).toEqual(detail(2));
  expect(store.configs).toEqual([file(2)]);
});

test('releasing the owning view prevents its pending reads from restoring abandoned state', async () => {
  const store = useServersStore();
  const server = deferred<ServerDetail>();
  const configs = deferred<ServerConfig[]>();
  respond = (request) => request.url?.endsWith('/configs') ? configs.promise : server.promise;
  const reading = store.fetchServer(1);
  const readingConfigs = store.fetchConfigs(1);
  store.invalidateDetailReads(store.getDetailReadToken());
  expect(store.loading).toBe(false);
  server.resolve(detail(1));
  configs.resolve([file(1)]);
  await Promise.all([reading, readingConfigs]);
  expect(store.current).toBeNull();
  expect(store.configs).toEqual([]);
});

test('late file upload and delete for A cannot modify B files', async () => {
  const store = useServersStore();
  store.current = detail(1);
  store.configs = [file(1)];
  const upload = deferred<ServerConfig>();
  const deletion = deferred<void>();
  respond = (request) => request.method === 'post' ? upload.promise
    : request.method === 'delete' ? deletion.promise : detail(2);
  const uploading = store.uploadConfig(1, new File(['data'], 'server.cfg'));
  const deleting = store.deleteConfig(1, 20);
  await store.fetchServer(2);
  upload.resolve(file(1, 99));
  deletion.resolve();
  await Promise.all([uploading, deleting]);
  expect(store.current).toEqual(detail(2));
  expect(store.configs).toEqual([file(2)]);
});

test('file upload and delete still update the active server files', async () => {
  const store = useServersStore();
  store.current = detail(1);
  store.configs = [file(1)];
  respond = (request) => request.method === 'post' ? file(1, 99) : undefined;
  await store.uploadConfig(1, new File(['data'], 'server.cfg'));
  expect(store.configs).toEqual([file(1, 99), file(1)]);
  await store.deleteConfig(1, 99);
  expect(store.configs).toEqual([file(1)]);
});

test('saving contents sends the exact revision and empty content, updates metadata without replacing server drafts', async () => {
  const store = useServersStore();
  store.current = detail(1);
  store.current.name = 'Retained server name';
  store.configs = [file(1), file(1, 11)];
  store.current.configs = [...store.configs];
  const updated = { ...file(1), size: 0 };
  respond = (request) => {
    expect(request.method).toBe('put');
    expect(request.url).toBe('/servers/1/configs/10/content');
    expect(JSON.parse(request.data)).toEqual({ content: '', revision: 'original' });
    return { config: updated, revision: 'saved' };
  };
  expect(await store.saveConfigContent(1, 10, { content: '', revision: 'original' }))
    .toEqual({ config: updated, revision: 'saved' });
  expect(store.configs).toEqual([updated, file(1, 11)]);
  expect(store.current.configs).toEqual([updated, file(1, 11)]);
  expect(store.current.name).toBe('Retained server name');
});

test('late content save cannot update another server or a newer visit to the same server', async () => {
  for (const nextId of [1, 2]) {
    const store = useServersStore();
    store.current = detail(1);
    store.configs = [file(1)];
    const result = deferred<{ config: ServerConfig; revision: string }>();
    respond = (request) => request.method === 'put' ? result.promise : detail(nextId);
    const saving = store.saveConfigContent(1, 10, { content: 'old', revision: 'old' });
    await store.fetchServer(nextId);
    const updated = { ...file(1), size: 999 };
    result.resolve({ config: updated, revision: 'late' });
    expect(await saving).toEqual({ config: updated, revision: 'late' });
    expect(store.current).toEqual(detail(nextId));
    expect(store.configs).toEqual([file(nextId)]);
  }
});

test('content save invalidates older config reads and newer saves win out-of-order completions', async () => {
  const store = useServersStore();
  store.current = detail(1);
  store.configs = [file(1)];
  const oldRead = deferred<ServerConfig[]>();
  const oldSave = deferred<{ config: ServerConfig; revision: string }>();
  const newSave = deferred<{ config: ServerConfig; revision: string }>();
  let writes = 0;
  respond = (request) => request.method === 'get' ? oldRead.promise : ++writes === 1 ? oldSave.promise : newSave.promise;
  const reading = store.fetchConfigs(1);
  const first = store.saveConfigContent(1, 10, { content: 'one', revision: 'r1' });
  const second = store.saveConfigContent(1, 10, { content: 'two', revision: 'r2' });
  const latest = { ...file(1), size: 3 };
  newSave.resolve({ config: latest, revision: 'r3' });
  await second;
  oldSave.resolve({ config: { ...file(1), size: 100 }, revision: 'r2' });
  oldRead.resolve([file(1)]);
  await Promise.all([first, reading]);
  expect(store.configs).toEqual([latest]);
  expect(store.current.configs).toEqual([latest]);
});

test('rejected contents save leaves metadata intact and propagates conflicts for draft retention', async () => {
  const store = useServersStore();
  store.current = detail(1);
  store.configs = [file(1)];
  const conflict = { response: { status: 409, data: { message: 'File changed' } } };
  respond = () => { throw conflict; };
  await expect(store.saveConfigContent(1, 10, { content: 'draft', revision: 'old' })).rejects.toEqual(conflict);
  expect(store.current).toEqual(detail(1));
  expect(store.configs).toEqual([file(1)]);
});

test('contents API reads the selected file without normalizing BOM or line endings', async () => {
  const content = { content: '\uFEFFname=é\r\n', revision: 'opaque-revision', maxBytes: 65536 };
  respond = (request) => {
    expect(request.method).toBe('get');
    expect(request.url).toBe('/servers/7/configs/11/content');
    return content;
  };
  expect(await getServerConfigContent(7, 11)).toEqual(content);
});
