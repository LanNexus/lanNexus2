import { api } from './axios';
import { downloadAttachment } from './download';
import type { PaginationMeta } from './games';
import type { AgentLog } from './agents';

export type ScriptReviewOperation = 'install' | 'uninstall' | 'play' | 'stop' | 'query';
export interface ScriptReviewItem {
  operation: ScriptReviewOperation;
  script: string | null;
  workspace: Record<string, unknown> | null;
  revision: string;
  references: { blockId: string | null; kind: 'library' | 'config'; value: unknown }[];
  needsReview: boolean;
  generatedScript: string | null;
  overwriteRequired: boolean;
}
export interface ServerScriptReview {
  sourceRepoId: number | null;
  files: { id: number; name: string; originalFilename: string }[];
  configs: { id: number; name: string; url: string }[];
  operations: ScriptReviewItem[];
}
export async function getServerScriptReview(id: number) {
  return (await api.get<ServerScriptReview>(`/servers/${id}/script-review`)).data;
}
export async function repairServerScript(id: number, input: { operation: ScriptReviewOperation; revision: string; mappings: { blockId: string; value: string }[]; acknowledgeOverwrite: boolean }) {
  return (await api.post<Pick<ScriptReviewItem, 'operation' | 'script' | 'workspace'>>(`/servers/${id}/script-review`, input)).data;
}

export interface RconSettings {
  protocol: string | null;
  port: number | null;
  hasPassword: boolean;
  protocols: { id: string; label: string }[];
}

export async function getRconSettings(id: number) {
  return (await api.get<RconSettings>(`/servers/${id}/rcon/settings`)).data;
}

export async function updateRconSettings(id: number, input: { protocol: string; port: number; password?: string | null }) {
  return (await api.patch<RconSettings>(`/servers/${id}/rcon/settings`, input)).data;
}

export async function deleteRconSettings(id: number) {
  await api.delete(`/servers/${id}/rcon/settings`);
}

export async function getRconStatus(id: number) {
  return (await api.get<{ configured: boolean }>(`/servers/${id}/rcon/status`)).data;
}

export async function sendRconCommand(id: number, command: string) {
  return (await api.post<{ output: string }>(`/servers/${id}/rcon/commands`, { command })).data;
}

export type ServerStatus = 'stopped' | 'starting' | 'running' | 'stopping';
export type ServerInstallStatus = 'idle' | 'installing' | 'failed';
export type ServerConfigScalarType = 'text' | 'number' | 'boolean';
export type ServerConfigValueType = ServerConfigScalarType | 'json' | 'dropdown' | 'library-file';
export interface ServerConfigOption {
  name: string;
  value: string | number | boolean;
}
export type ServerConfigField =
  | { key: string; type: Exclude<ServerConfigValueType, 'dropdown'> }
  | { key: string; type: 'dropdown'; options: ServerConfigOption[] };

export interface Server {
  id: number;
  name: string;
  description: string | null;
  /** True when the name was derived from the game and follows game renames. */
  nameAuto: boolean;
  gameId: string;
  agentId: number | null;
  /** Provenance for servers imported from a remote repo. */
  sourceRepoId: number | null;
  sourceServerId: string | null;
  sourceRepoGeneration: string | null;
  sourceRevision: number | null;
  sourceRevisionDigest: string | null;
  archive: string | null;
  archiveChecksum: string | null;
  steamAppId: string | null;
  executable: string | null;
  gamedigType: string | null;
  queryPort: number | null;
  serverPort: number | null;
  maxPlayers: number | null;
  serverConfig: Record<string, unknown> | null;
  serverConfigFields: ServerConfigField[] | null;
  status: ServerStatus;
  installStatus: ServerInstallStatus;
  isInstalled: boolean;
  pid: number | null;
  currentPlayers: number | null;
  autoStart: boolean;
  install: string | null;
  uninstall: string | null;
  play: string | null;
  stop: string | null;
  query: string | null;
  installBlockly: Record<string, unknown> | null;
  uninstallBlockly: Record<string, unknown> | null;
  playBlockly: Record<string, unknown> | null;
  stopBlockly: Record<string, unknown> | null;
  queryBlockly: Record<string, unknown> | null;
  gameName: string | null;
  agentName: string | null;
  agentIp: string | null;
  agentStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServerGame {
  id: string;
  name: string;
  icon: string | null;
  gamedigType: string | null;
  queryPort: number | null;
}

export interface ServerAgent {
  id: number;
  name: string;
  ip: string;
  status: string;
  apiPort: number | null;
}

export interface ServerConfig {
  id: number;
  serverId: number;
  name: string;
  description: string | null;
  filename: string;
  url: string;
  size: number | null;
  createdAt: string;
}

export interface ServerDetail extends Server {
  game: ServerGame | null;
  agent: ServerAgent | null;
  configs: ServerConfig[];
}

export interface PaginatedServers {
  items: Server[];
  meta: PaginationMeta;
}

export interface ListServersParams {
  page?: number;
  perPage?: number;
  search?: string;
  gameId?: string;
  agentId?: number;
  status?: ServerStatus;
}

export interface MatchmakingServer {
  serverId: number;
  gameId: string;
  name: string;
  status: ServerStatus;
  installStatus: ServerInstallStatus;
  agentStatus: string | null;
  ipAddress: string | null;
  serverPort: number | null;
  currentPlayers: number | null;
  maxPlayers: number | null;
  canAttemptJoin: boolean;
  requiresJoinLink?: boolean;
}

export interface MatchmakingConnection {
  gameId: string;
  serverId: number;
  ipAddress: string;
  serverPort: number;
  connect: string;
  joinLink?: string;
  currentPlayers: number;
  maxPlayers: number;
  queriedAt: string;
  verified: true;
}

export type ListGameServersParams = Pick<ListServersParams, 'page' | 'perPage' | 'search' | 'status'>;

export async function listGameServers(gameId: string, params?: ListGameServersParams) {
  const { data } = await api.get<{ items: MatchmakingServer[]; meta: PaginationMeta }>(
    `/games/${encodeURIComponent(gameId)}/servers`, { params },
  );
  return data;
}

export async function getGameServerConnection(gameId: string, serverId: number) {
  const { data } = await api.get<MatchmakingConnection>(
    `/games/${encodeURIComponent(gameId)}/servers/${serverId}/connection`,
  );
  return data;
}

export interface CreateServerPayload {
  /** Optional: a blank name is derived from the game on the server. */
  name?: string;
  description?: string | null;
  gameId: string;
  agentId?: number | null;
  archive?: string;
  archiveChecksum?: string;
  steamAppId?: string | null;
  executable?: string;
  gamedigType?: string | null;
  queryPort?: number;
  serverPort?: number;
  maxPlayers?: number;
  serverConfig?: Record<string, unknown>;
  serverConfigFields?: ServerConfigField[] | null;
  status?: ServerStatus;
  installStatus?: ServerInstallStatus;
  isInstalled?: boolean;
  pid?: number | null;
  currentPlayers?: number;
  autoStart?: boolean;
  // Nullable so a cleared script persists as NULL (undefined means "leave unchanged").
  install?: string | null;
  uninstall?: string | null;
  play?: string | null;
  stop?: string | null;
  query?: string | null;
  installBlockly?: Record<string, unknown>;
  uninstallBlockly?: Record<string, unknown>;
  playBlockly?: Record<string, unknown>;
  stopBlockly?: Record<string, unknown>;
  queryBlockly?: Record<string, unknown>;
}

export type UpdateServerPayload = Partial<CreateServerPayload>;

export interface ServerStatusInfo {
  online: boolean;
  type: string;
  host: string;
  port: number | null;
  name: string;
  map: string;
  password: boolean;
  playerCount: number;
  maxPlayers: number;
  players: { name: string; score: number | null }[];
  bots: { name: string; score: number | null }[];
  connect: string;
  ping: number;
  version: string;
  queriedAt: string;
  cached: boolean;
}

export interface ServerStatusParams {
  host?: string;
  port?: number;
  socketTimeout?: number;
  attemptTimeout?: number;
  maxRetries?: number;
}

export async function listServers(params?: ListServersParams) {
  const { data } = await api.get<PaginatedServers>('/servers', { params });
  return data;
}

export async function getServer(id: number) {
  const { data } = await api.get<ServerDetail>(`/servers/${id}`);
  return data;
}

export async function getServerLogs(id: number) {
  const { data } = await api.get<{ items: AgentLog[] }>(`/servers/${id}/logs`);
  return data;
}

export async function createServer(payload: CreateServerPayload) {
  const { data } = await api.post<Server>('/servers', payload);
  return data;
}

export async function cloneServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/clone`);
  return data;
}

export async function convertServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/convert`);
  return data;
}

export async function updateServer(id: number, payload: UpdateServerPayload) {
  const { data } = await api.patch<Server & { agent?: ServerAgent | null }>(`/servers/${id}`, payload);
  return data;
}

export async function updateServerConfiguration(id: number, serverConfig: Record<string, unknown>) {
  const { data } = await api.patch<Server>(`/servers/${id}/configuration`, { serverConfig });
  return data;
}

export async function deleteServer(id: number) {
  await api.delete(`/servers/${id}`);
}

export async function uploadServerArchive(id: number, file: File) {
  const formData = new FormData();
  formData.append('archive', file);
  const { data } = await api.post<Server>(`/servers/${id}/archive`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function removeServerArchive(id: number) {
  const { data } = await api.delete<Server>(`/servers/${id}/archive`);
  return data;
}

export async function listServerConfigs(id: number) {
  const { data } = await api.get<ServerConfig[]>(`/servers/${id}/configs`);
  return data;
}

export async function uploadServerConfig(
  id: number,
  file: File,
  name?: string,
  description?: string,
) {
  const formData = new FormData();
  formData.append('file', file);
  if (name) formData.append('name', name);
  if (description) formData.append('description', description);
  const { data } = await api.post<ServerConfig>(`/servers/${id}/configs`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function deleteServerConfig(id: number, configId: number) {
  await api.delete(`/servers/${id}/configs/${configId}`);
}

export interface ServerConfigContent {
  content: string;
  revision: string;
  maxBytes: number;
}

export interface UpdateServerConfigContentPayload {
  content: string;
  revision: string;
}

export async function getServerConfigContent(id: number, configId: number) {
  const { data } = await api.get<ServerConfigContent>(`/servers/${id}/configs/${configId}/content`);
  return data;
}

export async function updateServerConfigContent(id: number, configId: number, payload: UpdateServerConfigContentPayload) {
  const { data } = await api.put<{ config: ServerConfig; revision: string }>(`/servers/${id}/configs/${configId}/content`, payload);
  return data;
}

export async function getServerLiveStatus(id: number, params?: ServerStatusParams) {
  const { data } = await api.get<ServerStatusInfo>(`/servers/${id}/status`, { params });
  return data;
}

// ── Lifecycle triggers ──────────────────────────────────────────────────────

export async function installServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/install`);
  return data;
}

export async function uninstallServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/uninstall`);
  return data;
}

export async function startServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/start`);
  return data;
}

export async function stopServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/stop`);
  return data;
}

export async function restartServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/restart`);
  return data;
}

export async function reinstallServer(id: number) {
  const { data } = await api.post<Server>(`/servers/${id}/reinstall`);
  return data;
}

export interface GetOrStartResult {
  ipAddress?: string;
  serverPort?: number;
  maxPlayers?: number | null;
  connect?: string;
  message?: string;
  gameId: string;
  serverId?: number;
}

export async function getOrStartGame(gameId: string) {
  const { data } = await api.post<GetOrStartResult>(`/games/${gameId}/get-or-start`);
  return data;
}

// ── Export / import ────────────────────────────────────────────────────────

export async function exportServer(id: number): Promise<void> {
  downloadAttachment(`/servers/${id}/export`);
}

export async function importServer(file: File) {
  const formData = new FormData();
  formData.append('file', file);
  const { data } = await api.post<Server>('/servers/import', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}
