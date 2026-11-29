import { api } from './axios';

export interface AuthUser {
  id: number;
  email: string | null;
  displayName: string | null;
  avatarOptions?: Record<string, unknown> | null;
  themeMode?: string;
  role?: string;
  integrationSetupRequired?: boolean;
}

export interface AuthConfig {
  serverId: string;
  serverName: string;
  mode: 'basic' | 'discord';
  protocolVersion: number;
}

export async function getAuthConfig() {
  const { data } = await api.get<AuthConfig>('/auth/config');
  return data;
}

export async function login(email: string, password: string) {
  const { data } = await api.post<AuthUser>('/auth/login', { email, password });
  return data;
}

export async function register(
  email: string,
  password: string,
  displayName?: string,
  avatarOptions?: Record<string, unknown>,
) {
  const { data } = await api.post<AuthUser>('/auth/register', {
    email,
    password,
    displayName,
    avatarOptions,
  });
  return data;
}

export async function logout() {
  await api.post('/auth/logout');
}

export async function me() {
  const { data } = await api.get<AuthUser>('/auth/me');
  return data;
}

export async function updateProfile(payload: {
  email?: string;
  displayName?: string | null;
  avatarOptions?: Record<string, unknown> | null;
  themeMode?: 'light' | 'dark' | 'system';
}) {
  const { data } = await api.put<AuthUser>('/auth/profile', payload);
  return data;
}

export async function updatePassword(payload: { currentPassword: string; newPassword: string }) {
  await api.put('/auth/password', payload);
}

// Discord OAuth
export function getDiscordLoginUrl(): string {
  return '/api/v1/auth/discord';
}

export async function getDiscordStatus(): Promise<boolean> {
  const { data } = await api.get<{ linked: boolean }>('/auth/discord/status');
  return data.linked;
}

export async function unlinkDiscord(): Promise<void> {
  await api.delete('/auth/discord');
}
