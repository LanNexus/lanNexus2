import { api } from './axios';

export interface Game {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  type: string;
  status: string;
  needsKey: boolean;
  executable: string | null;
  executables: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface PaginatedGames {
  items: Game[];
  meta: PaginationMeta;
}

export interface ListGamesParams {
  page?: number;
  perPage?: number;
  search?: string;
  type?: string;
  status?: string;
}

export async function listGames(params?: ListGamesParams) {
  const { data } = await api.get<PaginatedGames>('/games', { params });
  return data;
}

export async function getGame(id: string) {
  const { data } = await api.get<Game>(`/games/${id}`);
  return data;
}

export async function createGame(payload: Partial<Game>) {
  const { data } = await api.post<Game>('/games', payload);
  return data;
}

export async function updateGame(id: string, payload: Partial<Game>) {
  const { data } = await api.patch<Game>(`/games/${id}`, payload);
  return data;
}

export async function deleteGame(id: string) {
  await api.delete(`/games/${id}`);
}

export async function uploadGameImages(files: Record<string, File>) {
  const formData = new FormData();
  for (const [field, file] of Object.entries(files)) {
    if (file) formData.append(field, file);
  }
  const { data } = await api.post<Record<string, string>>('/games/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}
