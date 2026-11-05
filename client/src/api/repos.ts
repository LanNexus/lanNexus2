import { api } from './axios';
import type { Game } from './games';

export interface Repo {
  id: number;
  name: string;
  baseUrl: string;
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
}

export interface UpdateRepoPayload {
  name?: string;
  baseUrl?: string;
}

export interface RepoHealth {
  reachable: boolean;
  statusCode?: number;
  latencyMs: number;
  status?: string;
  error?: string;
}

export interface RemoteGameSummary {
  id: string;
  name: string;
  type: string;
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

// Remote game detail may carry extra metadata beyond the summary fields.
export type RemoteGameDetail = RemoteGameSummary & Record<string, unknown>;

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

export async function getRemoteGame(repoId: number, gameId: string) {
  const { data } = await api.get<RemoteGameDetail>(`/repos/${repoId}/games/${gameId}`);
  return data;
}

export async function importRemoteGame(repoId: number, gameId: string) {
  const { data } = await api.post<Game>(`/repos/${repoId}/games/${gameId}/import`);
  return data;
}
