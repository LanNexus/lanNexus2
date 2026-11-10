import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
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
      const log = payload as AgentLogPayload;
      if (logsAgentId.value !== log.agentId) return;
      if (logs.value.some((entry) => entry.id === log.id)) return;
      // Keep the live buffer bounded on long-lived detail views.
      if (logs.value.length >= 200) logs.value.pop();
      logs.value.unshift(log);
      const total = logsMeta.value.total + 1;
      logsMeta.value = {
        ...logsMeta.value,
        total,
        totalPages:
          logsMeta.value.perPage > 0 ? Math.ceil(total / logsMeta.value.perPage) : 0,
      };
    };

    agentEventHandlers = [
      { event: 'agent:online', handler: handleOnline },
      { event: 'agent:offline', handler: handleOffline },
      { event: 'agent:updated', handler: handleUpdated },
      { event: 'agent:log', handler: handleLog },
    ];
    agentEventHandlers.forEach(({ event, handler }) => wsOn(event, handler));

    return () => unsubscribeFromAgentEvents();
  }

  function unsubscribeFromAgentEvents() {
    agentEventHandlers.forEach(({ event, handler }) => wsOff(event, handler));
    agentEventHandlers = [];
  }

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
    logsAgentId.value = agentId;
    logsLoading.value = true;
    try {
      const result = await agentsApi.getAgentLogs(agentId, {
        level: logsLevel.value || undefined,
        ...params,
      });
      logs.value = result.items;
      logsMeta.value = result.meta;
    } finally {
      logsLoading.value = false;
    }
  }

  async function addLog(agentId: number, payload: CreateAgentLogPayload) {
    const log = await agentsApi.createAgentLog(agentId, payload);
    logs.value.unshift(log);
    return log;
  }

  function setSearch(term: string) {
    searchTerm.value = term;
  }

  function setStatusFilter(status: AgentStatus | '') {
    statusFilter.value = status;
  }

  function setLogsLevel(level: AgentLogLevel | '') {
    logsLevel.value = level;
  }

  function clearCurrent() {
    current.value = null;
  }

  function clearLogs() {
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
