import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import * as serversApi from '../api/servers';
import type {
  Server,
  ServerAgent,
  ServerDetail,
  ServerConfig,
  ServerGame,
  ServerStatus,
  ListServersParams,
  CreateServerPayload,
  UpdateServerPayload,
  ServerStatusInfo,
  ServerStatusParams,
} from '../api/servers';
import { wsService } from '../services/websocket';

export const useServersStore = defineStore('servers', () => {
  // State
  const servers = ref<Server[]>([]);
  const current = ref<ServerDetail | null>(null);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);
  const searchTerm = ref('');
  const gameFilter = ref('');
  const agentFilter = ref<number | ''>('');
  const statusFilter = ref<ServerStatus | ''>('');

  // Detail sub-state
  const configs = ref<ServerConfig[]>([]);
  const liveStatus = ref<ServerStatusInfo | null>(null);
  let detailReadToken = 0;
  let configReadToken = 0;
  let liveStatusReadToken = 0;
  let detailReadOwner: number | null = null;

  function getDetailReadToken() {
    return detailReadToken;
  }

  // A view can release only its own read, without cancelling a newer route's read.
  function invalidateDetailReads(token?: number) {
    if (token !== undefined && token !== detailReadToken) return;
    detailReadToken++;
    configReadToken++;
    detailReadOwner = null;
    loading.value = false;
  }

  // Getters
  const hasServers = computed(() => servers.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);

  function mergeCurrentServer(update: Partial<Server> & { id: number; agent?: ServerAgent | null }) {
    if (current.value?.id !== update.id) return;
    if (update.agentId !== undefined && update.agentId !== current.value.agentId) {
      invalidateLiveStatus();
      current.value = { ...current.value, ...update, agent: update.agent ?? null };
    } else {
      current.value = { ...current.value, ...update };
    }
  }

  function invalidateLiveStatus() {
    liveStatusReadToken++;
    liveStatus.value = null;
  }

  // ── WebSocket subscriptions ───────────────────────────────────────────
  // Bound now so the handlers keep their `this`-free shape when called later.
  const wsOn = wsService.on.bind(wsService);

  wsOn('server:created', (payload) => {
    const server = payload as Server;
    if (!servers.value.some((s) => s.id === server.id)) {
      servers.value.unshift(server);
      meta.value.total += 1;
      meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
    }
  });

  wsOn('server:updated', (payload) => {
    const server = payload as Server & { agent?: ServerAgent | null };
    const idx = servers.value.findIndex((s) => s.id === server.id);
    if (idx !== -1) servers.value[idx] = server;
    mergeCurrentServer(server);
  });

  wsOn('server:deleted', (payload) => {
    const { id } = payload as { id: number };
    servers.value = servers.value.filter((s) => s.id !== id);
    if (current.value?.id === id) current.value = null;
    meta.value.total = Math.max(0, meta.value.total - 1);
    meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
  });

  wsOn('server:status', (payload) => {
    const update = payload as Partial<Server> & { id: number };
    const idx = servers.value.findIndex((s) => s.id === update.id);
    if (idx !== -1) servers.value[idx] = { ...servers.value[idx], ...update } as Server;
    mergeCurrentServer(update);
  });

  wsOn('game:updated', (payload) => {
    const game = payload as ServerGame;
    if (current.value?.game?.id === game.id) {
      current.value = { ...current.value, game: {
        id: game.id, name: game.name, icon: game.icon, gamedigType: game.gamedigType, queryPort: game.queryPort,
      } };
    }
  });

  wsOn('connection:ready', () => {
    const id = current.value?.id;
    if (id !== undefined) void applyServerResponse(id, serversApi.getServer).catch(() => {});
  });

  // Actions
  async function fetchServers(params?: ListServersParams) {
    loading.value = true;
    try {
      const result = await serversApi.listServers({
        search: searchTerm.value || undefined,
        gameId: gameFilter.value || undefined,
        agentId: agentFilter.value || undefined,
        status: statusFilter.value || undefined,
        ...params,
      });
      servers.value = result.items;
      meta.value = result.meta;
    } finally {
      loading.value = false;
    }
  }

  async function fetchServer(id: number) {
    const token = ++detailReadToken;
    const configsToken = ++configReadToken;
    detailReadOwner = id;
    loading.value = true;
    try {
      const server = await serversApi.getServer(id);
      if (token === detailReadToken) {
        current.value = server;
        if (configsToken === configReadToken) configs.value = server.configs;
      }
      return server;
    } catch {
      if (token === detailReadToken) {
        current.value = null;
        if (configsToken === configReadToken) configs.value = [];
      }
      return null;
    } finally {
      if (token === detailReadToken) loading.value = false;
    }
  }

  async function createServer(payload: CreateServerPayload) {
    const server = await serversApi.createServer(payload);
    if (!searchTerm.value && !gameFilter.value && !agentFilter.value && !statusFilter.value) {
      servers.value.unshift(server);
      meta.value.total += 1;
      meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
    } else {
      await fetchServers();
    }
    return server;
  }

  async function updateServer(id: number, payload: UpdateServerPayload) {
    const previousAgentId = current.value?.id === id ? current.value.agentId : undefined;
    const previousListAgentId = servers.value.find((server) => server.id === id)?.agentId;
    const updated = await serversApi.updateServer(id, payload);
    const idx = servers.value.findIndex((server) => server.id === id);
    const item = servers.value[idx];
    if (item && (updated.agent === undefined || item.agentId === previousListAgentId && item.agentId !== updated.agentId)) {
      servers.value[idx] = updated;
    }
    // The assignment event may have already updated the detail or been superseded.
    if (updated.agent === undefined || current.value?.id === id && current.value.agentId === previousAgentId &&
        current.value.agentId !== updated.agentId) {
      mergeCurrentServer(updated);
    }
    return updated;
  }

  async function deleteServer(id: number) {
    await serversApi.deleteServer(id);
    servers.value = servers.value.filter((s) => s.id !== id);
    if (current.value?.id === id) current.value = null;
    meta.value.total = Math.max(0, meta.value.total - 1);
    meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
  }

  async function uploadArchive(id: number, file: File) {
    const updated = await serversApi.uploadServerArchive(id, file);
    const idx = servers.value.findIndex((s) => s.id === id);
    if (idx !== -1) servers.value[idx] = updated;
    if (current.value?.id === id) {
      current.value = { ...current.value, ...updated };
    }
    return updated;
  }

  async function removeArchive(id: number) {
    const updated = await serversApi.removeServerArchive(id);
    const idx = servers.value.findIndex((s) => s.id === id);
    if (idx !== -1) servers.value[idx] = updated;
    if (current.value?.id === id) {
      current.value = { ...current.value, ...updated };
    }
    return updated;
  }

  async function fetchConfigs(id: number) {
    const detailToken = detailReadToken;
    const owner = detailReadOwner ?? current.value?.id;
    const token = owner === undefined || owner === id ? ++configReadToken : null;
    const result = await serversApi.listServerConfigs(id);
    if (token !== null && token === configReadToken && detailToken === detailReadToken) {
      configs.value = result;
    }
    return result;
  }

  async function uploadConfig(id: number, file: File, name?: string, description?: string) {
    const config = await serversApi.uploadServerConfig(id, file, name, description);
    // An upload may finish after navigation to a different server.
    if (current.value?.id === id) configs.value.unshift(config);
    return config;
  }

  async function deleteConfig(id: number, configId: number) {
    await serversApi.deleteServerConfig(id, configId);
    if (current.value?.id === id) configs.value = configs.value.filter((c) => c.id !== configId);
  }

  async function saveConfigContent(id: number, configId: number, payload: serversApi.UpdateServerConfigContentPayload) {
    const detailToken = detailReadToken;
    const configToken = ++configReadToken;
    const result = await serversApi.updateServerConfigContent(id, configId, payload);
    if (detailToken === detailReadToken && configToken === configReadToken && current.value?.id === id) {
      configs.value = configs.value.map((config) => config.id === configId ? result.config : config);
      current.value.configs = current.value.configs.map((config) => config.id === configId ? result.config : config);
    }
    return result;
  }

  async function fetchLiveStatus(id: number, params?: ServerStatusParams) {
    const token = ++liveStatusReadToken;
    const result = await serversApi.getServerLiveStatus(id, params);
    if (token === liveStatusReadToken && current.value?.id === id) liveStatus.value = result;
    return result;
  }

  async function applyServerResponse(id: number, request: (id: number) => Promise<Server>) {
    const previousListItem = servers.value.find(s => s.id === id);
    const previousDetail = current.value;
    const updated = await request(id);
    // A status broadcast can arrive before the REST response. Keep the newer view.
    const idx = servers.value.findIndex((s) => s.id === id);
    if (idx !== -1 && servers.value[idx] === previousListItem) servers.value[idx] = updated;
    if (current.value?.id === id && current.value === previousDetail) {
      mergeCurrentServer(updated);
    }
    return updated;
  }

  function installServer(id: number) {
    return applyServerResponse(id, serversApi.installServer);
  }

  function convertServer(id: number) {
    return applyServerResponse(id, serversApi.convertServer);
  }

  function uninstallServer(id: number) {
    return applyServerResponse(id, serversApi.uninstallServer);
  }

  function startServer(id: number) {
    return applyServerResponse(id, serversApi.startServer);
  }

  function stopServer(id: number) {
    return applyServerResponse(id, serversApi.stopServer);
  }

  function restartServer(id: number) {
    return applyServerResponse(id, serversApi.restartServer);
  }

  function reinstallServer(id: number) {
    return applyServerResponse(id, serversApi.reinstallServer);
  }

  async function updateServerConfiguration(id: number, config: Record<string, unknown>) {
    const previousDetail = current.value?.id === id ? current.value : null;
    const previousItem = servers.value.find((server) => server.id === id);
    const updated = await serversApi.updateServerConfiguration(id, config);
    const idx = servers.value.findIndex((server) => server.id === id);
    const item = servers.value[idx];
    if (item && item.serverConfig === previousItem?.serverConfig) item.serverConfig = updated.serverConfig;
    if (current.value?.id === id && current.value.serverConfig === previousDetail?.serverConfig) {
      current.value = { ...current.value, serverConfig: updated.serverConfig };
    }
    return updated;
  }

  async function exportServer(id: number) {
    await serversApi.exportServer(id);
  }

  async function importServer(file: File) {
    const server = await serversApi.importServer(file);
    if (!searchTerm.value && !gameFilter.value && !agentFilter.value && !statusFilter.value) {
      servers.value.unshift(server);
      meta.value.total += 1;
      meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
    } else {
      await fetchServers();
    }
    return server;
  }

  function setSearch(term: string) {
    searchTerm.value = term;
  }

  function setGameFilter(gameId: string) {
    gameFilter.value = gameId;
  }

  function setAgentFilter(agentId: number | '') {
    agentFilter.value = agentId;
  }

  function setStatusFilter(status: ServerStatus | '') {
    statusFilter.value = status;
  }

  function clearCurrent() {
    invalidateDetailReads();
    current.value = null;
    invalidateLiveStatus();
  }

  function clearConfigs() {
    configReadToken++;
    configs.value = [];
  }

  return {
    // State
    servers,
    current,
    meta,
    loading,
    searchTerm,
    gameFilter,
    agentFilter,
    statusFilter,
    configs,
    liveStatus,
    // Getters
    hasServers,
    totalPages,
    // Actions
    fetchServers,
    fetchServer,
    getDetailReadToken,
    invalidateDetailReads,
    createServer,
    updateServer,
    convertServer,
    updateServerConfiguration,
    deleteServer,
    uploadArchive,
    removeArchive,
    fetchConfigs,
    uploadConfig,
    deleteConfig,
    saveConfigContent,
    fetchLiveStatus,
    invalidateLiveStatus,
    installServer,
    uninstallServer,
    startServer,
    stopServer,
    restartServer,
    reinstallServer,
    exportServer,
    importServer,
    setSearch,
    setGameFilter,
    setAgentFilter,
    setStatusFilter,
    clearCurrent,
    clearConfigs,
  };
});
