import { api } from './axios';
import type { GamePlatform } from './games';

export interface Repo {
  id: number;
  name: string;
  baseUrl: string;
  /** Whether a write token is stored for this repo. The token itself is never sent to the client. */
  hasAuthToken: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface PaginatedRepos {
  items: Repo[];
  meta: PaginationMeta;
}

export interface ListReposParams {
  page?: number;
  perPage?: number;
  search?: string;
}

export interface CreateRepoPayload {
  name: string;
  baseUrl: string;
  /** Write token the server presents to the repo for uploads/removes. */
  authToken?: string | null;
}

export interface UpdateRepoPayload {
  name?: string;
  baseUrl?: string;
  /** Omit to keep the stored token, null to clear it. */
  authToken?: string | null;
}

export interface RepoHealth {
  reachable: boolean;
  statusCode?: number;
  latencyMs: number;
  status?: string;
  error?: string;
}

export interface RepoImportCompatibility {
  sourceVersion: string | null;
  localVersion: string;
  status: 'compatible' | 'too_old' | 'newer' | 'unknown';
}

export async function getRepoImportCompatibility(repoId: number, kind: 'game' | 'server', itemId: string) {
  const path = kind === 'game' ? 'games' : 'servers';
  const { data } = await api.get<RepoImportCompatibility>(
    `/repos/${repoId}/${path}/${encodeURIComponent(itemId)}/compatibility`,
  );
  return data;
}

export type RepoUploadJob = ({
  kind: 'game';
  gameId: string;
  gameName: string;
} | {
  kind: 'server';
  serverId: string;
  serverName: string;
}) & {
  id: string;
  repoId: number;
  status: 'running' | 'succeeded' | 'failed';
  phase: 'preparing' | 'uploading' | 'finalizing';
  preparation: { writtenBytes: number; totalBytes: number; estimatedSeconds: number | null } | null;
  progress: { sentBytes: number; totalBytes: number; estimatedSeconds: number | null } | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  error: { code: string; message: string; outcomeUnknown: boolean } | null;
};

export interface RepoUploadUpdate {
  instanceId: string;
  job: RepoUploadJob;
}

export async function startRepoUpload(repoId: number, kind: RepoUploadJob['kind'], id: string) {
  const path = kind === 'game' ? 'games' : 'servers';
  const body = kind === 'game' ? { gameId: id } : { serverId: id };
  const { data } = await api.post<RepoUploadUpdate>(`/repos/${repoId}/${path}/upload-jobs`, body);
  return data;
}

export async function listRepoUploads(repoId: number) {
  const { data } = await api.get<{ instanceId: string; items: RepoUploadJob[] }>(
    `/repos/${repoId}/upload-jobs`,
  );
  return data;
}

export interface RemoteGameSummary {
  id: string;
  name: string;
  appVersion?: string | null;
  type: string;
  platform: GamePlatform;
  status: string;
  description: string | null;
  needsKey: boolean;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  executable: string | null;
  executables: string[];
  downloadUrl: string;
  size: number;
  sha256: string;
  updatedAt: string;
  steamAppId: string | null;
  rawgId: string | null;
  steamGridDbId: string | null;
}

export interface PaginatedRemoteGames {
  items: RemoteGameSummary[];
  meta: PaginationMeta;
}

export interface ListRemoteGamesParams {
  page?: number;
  perPage?: number;
  search?: string;
  type?: string;
  status?: string;
}

/** A remote game enriched with the repository it came from. */
export interface AggregatedRemoteGame extends RemoteGameSummary {
  repoId: number;
  repoName: string;
}

export interface RepoFetchStatus {
  repoId: number;
  name: string;
  ok: boolean;
  count: number;
  error?: string;
  truncated?: boolean;
}

export interface PaginatedAllRemoteGames {
  items: AggregatedRemoteGame[];
  meta: PaginationMeta;
  repos: RepoFetchStatus[];
  truncated?: boolean;
}

export interface ListAllRemoteGamesParams {
  page?: number;
  perPage?: number;
  search?: string;
  type?: string;
  status?: string;
}

// Remote game detail may carry extra metadata beyond the summary fields.
export type RemoteGameDetail = RemoteGameSummary & Record<string, unknown>;

export interface RemoteServerSummary {
  id: string;
  name: string;
  appVersion?: string | null;
  gameId: string | null;
  gameName: string | null;
  gamedigType: string | null;
  status: string | null;
  downloadUrl: string;
  size: number;
  sha256: string;
  updatedAt: string;
}

export interface PaginatedRemoteServers {
  items: RemoteServerSummary[];
  meta: PaginationMeta;
}

export interface ListRemoteServersParams {
  page?: number;
  perPage?: number;
  search?: string;
  gameId?: string;
}

export interface RemoteServerConfig {
  name: string;
  description?: string | null;
  filename: string;
  size?: number | null;
}

// Remote server detail: the exported manifest (passthrough) plus download
// metadata. The manifest carries the full server record, so runtime fields
// such as status/installStatus and the configs array are available here.
export type RemoteServerDetail = RemoteServerSummary & {
  game_name?: string | null;
  executable?: string | null;
  gamedigType?: string | null;
  status?: string | null;
  installStatus?: string | null;
  queryPort?: number | null;
  serverPort?: number | null;
  maxPlayers?: number | null;
  configs?: RemoteServerConfig[];
  [key: string]: unknown;
};

export async function listRepos(params?: ListReposParams) {
  const { data } = await api.get<PaginatedRepos>('/repos', { params });
  return data;
}

export async function getRepo(id: number) {
  const { data } = await api.get<Repo>(`/repos/${id}`);
  return data;
}

export async function createRepo(payload: CreateRepoPayload) {
  const { data } = await api.post<Repo>('/repos', payload);
  return data;
}

export async function updateRepo(id: number, payload: UpdateRepoPayload) {
  const { data } = await api.patch<Repo>(`/repos/${id}`, payload);
  return data;
}

export async function deleteRepo(id: number) {
  await api.delete(`/repos/${id}`);
}

export async function checkRepoHealth(id: number) {
  const { data } = await api.get<RepoHealth>(`/repos/${id}/health`);
  return data;
}

export async function listRemoteGames(repoId: number, params?: ListRemoteGamesParams) {
  const { data } = await api.get<PaginatedRemoteGames>(`/repos/${repoId}/games`, { params });
  return data;
}

export async function listAllRemoteGames(params?: ListAllRemoteGamesParams) {
  const { data } = await api.get<PaginatedAllRemoteGames>('/repos/games', { params });
  return data;
}

export async function getRemoteGame(repoId: number, gameId: string) {
  const { data } = await api.get<RemoteGameDetail>(`/repos/${repoId}/games/${gameId}`);
  return data;
}

export interface RepoImportJob {
  id: string;
  repoId: number;
  repoName: string;
  kind: 'game' | 'server';
  remoteId: string;
  name: string | null;
  status: 'running' | 'succeeded' | 'failed';
  phase: 'preparing' | 'downloading' | 'extracting';
  download: { receivedBytes: number; totalBytes: number | null; estimatedSeconds: number | null } | null;
  localId: string | null;
  error: string | null;
  revision: number;
}

export interface RepoImportUpdate {
  instanceId: string;
  job: RepoImportJob;
}

export async function startRepoImport(repoId: number, kind: RepoImportJob['kind'], remoteId: string, size: number) {
  const collection = kind === 'game' ? 'games' : 'servers';
  const { data } = await api.post<RepoImportUpdate>(
    `/repos/${repoId}/${collection}/${encodeURIComponent(remoteId)}/import-jobs`,
    { listedBytes: Number.isSafeInteger(size) && size > 0 ? size : undefined },
  );
  return data;
}

export async function listRepoImports() {
  const { data } = await api.get<{ instanceId: string; items: RepoImportJob[] }>('/repos/import-jobs');
  return data;
}

/** Upload one of the local library's games to a registered repository. */
export async function uploadGameToRepo(repoId: number, gameId: string) {
  const { data } = await api.post<RemoteGameDetail>(`/repos/${repoId}/games/upload`, { gameId });
  return data;
}

/** Remove a game from a registered repository. */
export async function removeGameFromRepo(repoId: number, gameId: string) {
  await api.delete(`/repos/${repoId}/games/${gameId}`);
}

export async function listRemoteServers(repoId: number, params?: ListRemoteServersParams) {
  const { data } = await api.get<PaginatedRemoteServers>(`/repos/${repoId}/servers`, { params });
  return data;
}

export async function getRemoteServer(repoId: number, serverId: string) {
  const { data } = await api.get<RemoteServerDetail>(`/repos/${repoId}/servers/${serverId}`);
  return data;
}

/** Remove a server from a registered repository. */
export async function removeServerFromRepo(repoId: number, serverId: string) {
  await api.delete(`/repos/${repoId}/servers/${serverId}`);
}
