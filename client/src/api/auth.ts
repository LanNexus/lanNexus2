import { api } from './axios';

export interface AuthUser {
  id: number;
  email: string;
  displayName: string | null;
  role?: string;
}

export async function login(email: string, password: string) {
  const { data } = await api.post<AuthUser>('/auth/login', { email, password });
  return data;
}

export async function register(email: string, password: string, displayName?: string) {
  const { data } = await api.post<AuthUser>('/auth/register', { email, password, displayName });
  return data;
}

export async function logout() {
  await api.post('/auth/logout');
}

export async function me() {
  const { data } = await api.get<AuthUser>('/auth/me');
  return data;
}
