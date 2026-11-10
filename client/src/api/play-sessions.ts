import { api } from './axios';
import type { PaginationMeta } from './games';

export interface PlaySession {
  id: number;
  gameId: string;
  gameName: string;
  gameIcon: string | null;
  userId: number;
  userName: string;
  userEmail: string | null;
  avatarOptions?: Record<string, unknown> | null;
  startedAt: string;
  endedAt: string | null;
  duration: number | null;
}

export interface SessionStats {
  activeSessions: number;
  totalSessions: number;
  uniqueGames: number;
  totalHours: number;
  topGames: {
    gameId: string;
    gameName: string;
    totalSeconds: number;
    sessionCount: number;
  }[];
}

export interface PaginatedSessions {
  items: PlaySession[];
  meta: PaginationMeta;
}

export async function startSession(gameId: string): Promise<PlaySession> {
  const { data } = await api.post<PlaySession>(`/games/${gameId}/sessions`);
  return data;
}

export async function endSession(gameId: string, sessionId: number): Promise<PlaySession> {
  const { data } = await api.patch<PlaySession>(`/games/${gameId}/sessions/${sessionId}`);
  return data;
}

export async function getGameSessions(gameId: string, active?: boolean): Promise<PlaySession[]> {
  const { data } = await api.get<PlaySession[]>(`/games/${gameId}/sessions`, {
    params: active ? { active } : {},
  });
  return data;
}

export async function getAllSessions(params?: {
  mode?: 'active';
  page?: number;
  perPage?: number;
}): Promise<PaginatedSessions> {
  const { data } = await api.get<PaginatedSessions>('/sessions', { params });
  return data;
}

export async function getSessionStats(): Promise<SessionStats> {
  const { data } = await api.get<SessionStats>('/sessions/stats');
  return data;
}
