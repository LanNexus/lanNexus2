import { api } from './axios';
import type { PaginationMeta } from './games';

export interface AdminUser {
  id: number;
  email: string | null;
  displayName: string | null;
  avatarOptions?: Record<string, unknown> | null;
  role: string;
  createdAt: string;
  updatedAt: string;
  cloudLinked?: boolean;
}

export interface PaginatedUsers {
  items: AdminUser[];
  meta: PaginationMeta;
}

export interface ListUsersParams {
  page?: number;
  perPage?: number;
}

export async function listUsers(params?: ListUsersParams) {
  const { data } = await api.get<PaginatedUsers>('/admin/users', { params });
  return data;
}

export async function getUser(id: number) {
  const { data } = await api.get<AdminUser>(`/admin/users/${id}`);
  return data;
}

export async function createUser(payload: {
  email: string;
  password: string;
  displayName?: string | null;
  role?: string;
  avatarOptions?: Record<string, unknown> | null;
}) {
  const { data } = await api.post<AdminUser>('/admin/users', payload);
  return data;
}

export async function updateUser(id: number, payload: {
  email?: string;
  displayName?: string | null;
  role?: string;
  avatarOptions?: Record<string, unknown> | null;
}) {
  const { data } = await api.patch<AdminUser>(`/admin/users/${id}`, payload);
  return data;
}

export async function deleteUser(id: number) {
  await api.delete(`/admin/users/${id}`);
}

export interface BrandingText {
  slogan: string | null;
  description: string | null;
}

export interface ServerBranding extends BrandingText {
  logoUrl: string | null;
  signInName: string | null;
}

export async function updateBranding(settings: Partial<Omit<ServerBranding, 'logoUrl'>>) {
  const { data } = await api.patch<ServerBranding>('/admin/branding', settings);
  return data;
}

export async function getBranding() {
  const { data } = await api.get<ServerBranding>('/admin/branding');
  return data;
}

export async function getBrandingLogo() {
  const { data } = await api.get<{ logoUrl: string | null }>('/branding');
  return data;
}

export async function getBrandingText() {
  const { data } = await api.get<BrandingText>('/branding/text');
  return data;
}

export async function uploadBrandingLogo(logo: File) {
  const body = new FormData();
  body.append('logo', logo);
  const { data } = await api.post<ServerBranding>('/admin/branding/logo', body, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function removeBrandingLogo() {
  await api.delete('/admin/branding/logo');
}

export interface IntegrationSettings {
  setupCompleted: boolean;
  discordClientId: string | null;
  discordRedirectUri: string | null;
  defaultDiscordRedirectUri: string;
  discordConfigured: boolean;
  hasDiscordClientSecret: boolean;
  cloudDiscordClientId: string | null;
  hasCloudDiscordClientSecret: boolean;
  cloudDiscordConfigured: boolean;
  hasSteamGridDbApiKey: boolean;
  hasRawgApiKey: boolean;
  igdbClientId: string | null;
  hasIgdbClientSecret: boolean;
}

export type UpdateIntegrationSettings = Partial<Record<
  'discordClientId' | 'discordClientSecret' | 'discordRedirectUri' | 'cloudDiscordClientId' | 'cloudDiscordClientSecret' | 'steamGridDbApiKey' |
  'rawgApiKey' | 'igdbClientId' | 'igdbClientSecret', string | null
>>;

export async function getIntegrationSettings() {
  const { data } = await api.get<IntegrationSettings>('/admin/integrations');
  return data;
}

export async function updateIntegrationSettings(settings: UpdateIntegrationSettings) {
  const { data } = await api.patch<IntegrationSettings>('/admin/integrations', settings);
  return data;
}

export interface CloudSettings {
  url: string | null;
  hasToken: boolean;
  configured: boolean;
  signIn: { enabled: boolean; cachedAccounts: number; lastSyncAt: string | null };
}

export type CloudCounts = Record<'games' | 'servers' | 'events' | 'activities', number>;

export async function getCloudSettings() {
  const { data } = await api.get<CloudSettings>('/admin/cloud');
  return data;
}

export async function saveCloudSettings(settings: { url: string | null; token?: string | null }) {
  const { data } = await api.put<CloudSettings>('/admin/cloud', settings);
  return data;
}

export async function pushCloudCatalog() {
  const { data } = await api.post<{ counts: CloudCounts; unavailableArtwork?: number; cloudDiscordPublished?: boolean }>('/admin/cloud/push', {});
  return data;
}
