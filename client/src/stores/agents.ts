import { defineStore } from 'pinia';
import { ref, computed, onScopeDispose } from 'vue';
import * as agentsApi from '../api/agents';
import type {
  Agent,
  AgentLog,
  AgentStatus,
  AgentLogLevel,
  AgentStatusPayload,
  AgentUpdatedPayload,
  AgentLogPayload,
  ListAgentsParams,
  ListAgentLogsParams,
  CreateAgentPayload,
  UpdateAgentPayload,
  CreateAgentLogPayload,
} from '../api/agents';
import { wsService } from '../services/websocket';

export const useAgentsStore = defineStore('agents', () => {
  // State
  const agents = ref<Agent[]>([]);
  const current = ref<Agent | null>(null);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);
  const searchTerm = ref('');
  const statusFilter = ref<AgentStatus | ''>('');

  // Logs state
  const logs = ref<AgentLog[]>([]);
  const logsMeta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const logsLoading = ref(false);
  const logsLevel = ref<AgentLogLevel | ''>('');
  const logsAgentId = ref<number | null>(null);
  let logsRequest = 0;
  let pendingLogs = new Map<number, AgentLog>();
  const seenLogIds = new Set<number>();
  let unsubscribeConnection: (() => void) | null = null;

  function sortLogs(entries: AgentLog[]) {
    return entries.sort((a, b) =>
      Date.parse(b.timestamp) - Date.parse(a.timestamp) || b.id - a.id);
  }

  function applyLog(log: AgentLog) {
    if (logsAgentId.value !== log.agentId) return;
    if (logsLevel.value && logsLevel.value !== log.level) return;
    if (seenLogIds.has(log.id)) return;
    seenLogIds.add(log.id);
    // Bound duplicate tracking as well as the displayed page.
    if (seenLogIds.size > 1000) seenLogIds.delete(seenLogIds.values().next().value!);
    if (logsLoading.value) pendingLogs.set(log.id, log);
    if (logsMeta.value.page === 1) {
      logs.value = sortLogs([...logs.value, log]).slice(0, logsMeta.value.perPage);
    }
    const total = logsMeta.value.total + 1;
    logsMeta.value = {
      ...logsMeta.value, total,
      totalPages: Math.ceil(total / logsMeta.value.perPage),
    };
  }

  // Getters
  const hasAgents = computed(() => agents.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);
  const totalLogPages = computed(() => logsMeta.value.totalPages);

  // ── WebSocket subscriptions ───────────────────────────────────────────
  // Live agent status, updates, and logs. Views subscribe on mount and
  // unsubscribe on unmount so handlers are only active while visible.
  const wsOn = wsService.on.bind(wsService);
  const wsOff = wsService.off.bind(wsService);
  let agentEventHandlers: { event: string; handler: (payload: unknown) => void }[] = [];

  function applyAgentStatus(id: number, status: AgentStatus) {
    // Keep the last-seen time when the agent goes offline; it records when the
    // agent was last reachable.
    const patch: Partial<Agent> = { status };
    if (status === 'online') patch.lastSeen = new Date().toISOString();

    const idx = agents.value.findIndex((a) => a.id === id);
    const existing = idx !== -1 ? agents.value[idx] : undefined;
    if (existing) agents.value[idx] = { ...existing, ...patch };
    if (current.value?.id === id) {
      current.value = { ...current.value, ...patch };
    }
  }

  function subscribeToAgentEvents(): () => void {
    unsubscribeFromAgentEvents();

    const handleOnline = (payload: unknown) => {
      applyAgentStatus((payload as AgentStatusPayload).id, 'online');
    };
    const handleOffline = (payload: unknown) => {
      applyAgentStatus((payload as AgentStatusPayload).id, 'offline');
    };
    const handleUpdated = (payload: unknown) => {
      const updated = payload as AgentUpdatedPayload;
      const idx = agents.value.findIndex((a) => a.id === updated.id);
      if (idx !== -1) agents.value[idx] = updated;
      if (current.value?.id === updated.id) current.value = updated;
    };
    const handleLog = (payload: unknown) => {
      applyLog(payload as AgentLogPayload);
    };

    agentEventHandlers = [
      { event: 'agent:online', handler: handleOnline },
      { event: 'agent:offline', handler: handleOffline },
      { event: 'agent:updated', handler: handleUpdated },
      { event: 'agent:log', handler: handleLog },
    ];
    agentEventHandlers.forEach(({ event, handler }) => wsOn(event, handler));
    unsubscribeConnection = wsService.onState((connected) => {
      if (connected && logsAgentId.value !== null) {
        // Re-read the selected page to recover events missed while offline.
        void fetchLogs(logsAgentId.value, {
          page: logsMeta.value.page, perPage: logsMeta.value.perPage,
        }).catch(() => { /* Keep the last readable page on a transient failure. */ });
      }
    });

    return () => unsubscribeFromAgentEvents();
  }

  function unsubscribeFromAgentEvents() {
    unsubscribeConnection?.();
    unsubscribeConnection = null;
    agentEventHandlers.forEach(({ event, handler }) => wsOff(event, handler));
    agentEventHandlers = [];
  }

  onScopeDispose(() => {
    unsubscribeFromAgentEvents();
    clearLogs();
  });

  // Actions
  async function fetchAgents(params?: ListAgentsParams) {
    loading.value = true;
    try {
      const result = await agentsApi.listAgents({
        search: searchTerm.value || undefined,
        status: statusFilter.value || undefined,
        ...params,
      });
      agents.value = result.items;
      meta.value = result.meta;
    } finally {
      loading.value = false;
    }
  }

  async function fetchAgent(id: number) {
    loading.value = true;
    try {
      current.value = await agentsApi.getAgent(id);
      return current.value;
    } catch {
      current.value = null;
      return null;
    } finally {
      loading.value = false;
    }
  }

  async function createAgent(payload: CreateAgentPayload) {
    const agent = await agentsApi.createAgent(payload);
    if (!searchTerm.value && !statusFilter.value) {
      agents.value.unshift(agent);
      meta.value = {
        ...meta.value,
        total: meta.value.total + 1,
      };
      meta.value.totalPages =
        meta.value.perPage > 0 ? Math.ceil(meta.value.total / meta.value.perPage) : 0;
    } else {
      await fetchAgents();
    }
    return agent;
  }

  async function updateAgent(id: number, payload: UpdateAgentPayload) {
    const updated = await agentsApi.updateAgent(id, payload);
    const idx = agents.value.findIndex((a) => a.id === id);
    if (idx !== -1) agents.value[idx] = updated;
    if (current.value?.id === id) current.value = updated;
    return updated;
  }

  async function deleteAgent(id: number) {
    await agentsApi.deleteAgent(id);
    agents.value = agents.value.filter((a) => a.id !== id);
    if (current.value?.id === id) current.value = null;
    meta.value = {
      ...meta.value,
      total: Math.max(0, meta.value.total - 1),
    };
    meta.value.totalPages =
      meta.value.perPage > 0 ? Math.ceil(meta.value.total / meta.value.perPage) : 0;
  }

  async function fetchLogs(agentId: number, params?: ListAgentLogsParams) {
    const request = ++logsRequest;
    const page = params?.page ?? 1;
    const perPage = params?.perPage ?? logsMeta.value.perPage;
    const level = params?.level ?? logsLevel.value;
    const contextChanged = agentId !== logsAgentId.value || level !== logsLevel.value;
    const changed = contextChanged ||
      page !== logsMeta.value.page || perPage !== logsMeta.value.perPage;
    if (changed) {
      logs.value = [];
      seenLogIds.clear();
    }
    const initialTotal = contextChanged ? 0 : logsMeta.value.total;
    pendingLogs = new Map();
    const received = pendingLogs;
    logsAgentId.value = agentId;
    logsLevel.value = level;
    logsMeta.value = { ...logsMeta.value, page, perPage, total: initialTotal,
      totalPages: Math.ceil(initialTotal / perPage) };
    logsLoading.value = true;
    try {
      const result = await agentsApi.getAgentLogs(agentId, {
        page, perPage, level: level || undefined,
      });
      if (request !== logsRequest) return;
      const byId = new Map(result.items.map((log) => [log.id, log]));
      if (page === 1) received.forEach((log) => byId.set(log.id, log));
      logs.value = sortLogs([...byId.values()]).slice(0, result.meta.perPage);
      result.items.forEach((log) => seenLogIds.add(log.id));
      // The watermark covers the entire filtered snapshot, not just this page:
      // backdated logs can have higher IDs while appearing on historical pages.
      const newerEvents = [...received.values()]
        .filter((log) => log.id > result.snapshotWatermark).length;
      const total = result.meta.total + newerEvents;
      logsMeta.value = { ...result.meta, total,
        totalPages: Math.ceil(total / result.meta.perPage) };
    } catch (error) {
      if (request === logsRequest) throw error;
    } finally {
      if (request === logsRequest) {
        logsLoading.value = false;
        pendingLogs.clear();
      }
    }
  }

  async function addLog(agentId: number, payload: CreateAgentLogPayload) {
    const log = await agentsApi.createAgentLog(agentId, payload);
    applyLog(log);
    return log;
  }

  function setSearch(term: string) {
    searchTerm.value = term;
  }

  function setStatusFilter(status: AgentStatus | '') {
    statusFilter.value = status;
  }

  function setLogsLevel(level: AgentLogLevel | '') {
    if (logsLevel.value !== level) clearLogs();
    logsLevel.value = level;
  }

  function clearCurrent() {
    current.value = null;
  }

  function clearLogs() {
    ++logsRequest;
    pendingLogs.clear();
    seenLogIds.clear();
    logsLoading.value = false;
    logs.value = [];
    logsMeta.value = { page: 1, perPage: 20, total: 0, totalPages: 0 };
    logsAgentId.value = null;
  }

  return {
    // State
    agents,
    current,
    meta,
    loading,
    searchTerm,
    statusFilter,
    logs,
    logsMeta,
    logsLoading,
    logsLevel,
    logsAgentId,
    // Getters
    hasAgents,
    totalPages,
    totalLogPages,
    // Actions
    fetchAgents,
    fetchAgent,
    createAgent,
    updateAgent,
    deleteAgent,
    fetchLogs,
    addLog,
    setSearch,
    setStatusFilter,
    setLogsLevel,
    clearCurrent,
    clearLogs,
    subscribeToAgentEvents,
    unsubscribeFromAgentEvents,
  };
});
