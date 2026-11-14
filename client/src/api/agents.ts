import { api } from './axios';
import type { PaginationMeta } from './games';

export type AgentStatus = 'online' | 'offline';
export type AgentLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Agent {
  id: number;
  name: string;
  os: string;
  hostname: string | null;
  ip: string;
  apiPort: number | null;
  status: AgentStatus;
  version: string | null;
  lastSeen: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentLog {
  id: number;
  agentId: number;
  timestamp: string;
  level: AgentLogLevel;
  message: string;
  createdAt: string;
}

/** Payload for `agent:online` and `agent:offline` events. */
export interface AgentStatusPayload {
  id: number;
}

/** Payload for `agent:updated` events. */
export type AgentUpdatedPayload = Agent;

/** Payload for `agent:log` events. */
export type AgentLogPayload = AgentLog;

export interface PaginatedAgents {
  items: Agent[];
  meta: PaginationMeta;
}

export interface PaginatedAgentLogs {
  items: AgentLog[];
  meta: PaginationMeta;
  /** Greatest matching insertion ID in the same snapshot as items and total. */
  snapshotWatermark: number;
}

export interface ListAgentsParams {
  page?: number;
  perPage?: number;
  search?: string;
  status?: AgentStatus;
}

export interface ListAgentLogsParams {
  page?: number;
  perPage?: number;
  level?: AgentLogLevel;
}

export interface CreateAgentPayload {
  name: string;
  os: string;
  ip: string;
  apiPort?: number | null;
  status?: AgentStatus;
  version?: string | null;
}

export type UpdateAgentPayload = Partial<CreateAgentPayload>;

export interface CreateAgentLogPayload {
  level?: AgentLogLevel;
  message: string;
}

export async function listAgents(params?: ListAgentsParams) {
  const { data } = await api.get<PaginatedAgents>('/agents', { params });
  return data;
}

export async function getAgent(id: number) {
  const { data } = await api.get<Agent>(`/agents/${id}`);
  return data;
}

export async function createAgent(payload: CreateAgentPayload) {
  const { data } = await api.post<Agent>('/agents', payload);
  return data;
}

export async function updateAgent(id: number, payload: UpdateAgentPayload) {
  const { data } = await api.patch<Agent>(`/agents/${id}`, payload);
  return data;
}

export async function deleteAgent(id: number) {
  await api.delete(`/agents/${id}`);
}

export async function getAgentLogs(id: number, params?: ListAgentLogsParams) {
  const { data } = await api.get<PaginatedAgentLogs>(`/agents/${id}/logs`, { params });
  return data;
}

export async function createAgentLog(id: number, payload: CreateAgentLogPayload) {
  const { data } = await api.post<AgentLog>(`/agents/${id}/logs`, payload);
  return data;
}
