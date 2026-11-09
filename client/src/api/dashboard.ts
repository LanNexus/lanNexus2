import { api } from './axios';

export interface DashboardPlayer {
  userId: number;
  userName: string | null;
  userEmail: string | null;
  avatarOptions?: Record<string, unknown> | null;
}

export interface DashboardNow {
  type: 'activity' | 'game';
  id?: string;
  title?: string;
  description?: string | null;
  startTime?: string;
  endTime?: string;
  gameId: string;
  gameName: string | null;
  gameIcon: string | null;
  gameLogo?: string | null;
  gameHeaderImage?: string | null;
  gameHeroImage?: string | null;
  playerCount?: number;
  players: DashboardPlayer[];
}

export interface DashboardEvent {
  id: string;
  title: string;
  description: string | null;
  startTime: string;
  endTime: string;
  gameId: string | null;
  gameName: string | null;
  gameIcon: string | null;
  gameLogo: string | null;
  gameHeaderImage: string | null;
  gameHeroImage: string | null;
  players: DashboardPlayer[];
}

export interface DashboardActiveGame {
  gameId: string;
  gameName: string;
  gameIcon: string | null;
  gameLogo: string | null;
  gameHeaderImage: string | null;
  gameHeroImage: string | null;
  playerCount: number;
  players: DashboardPlayer[];
}

export interface DashboardStats {
  activePlayers: number;
  todaySessions: number;
  todayHours: number;
  allTimeHours: number;
  totalPlayers: number;
  topGameToday: {
    gameId: string;
    gameName: string;
    gameIcon: string | null;
    totalSeconds: number;
  } | null;
}

export interface DashboardData {
  now: DashboardNow | null;
  next: DashboardEvent | null;
  activeGames: DashboardActiveGame[];
  upcomingEvents: DashboardEvent[];
  stats: DashboardStats;
}

export async function getDashboard(): Promise<DashboardData> {
  const { data } = await api.get<DashboardData>('/activities/dashboard');
  return data;
}
