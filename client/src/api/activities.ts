import { api } from './axios';

export interface Activity {
  id: string;
  title: string;
  description: string | null;
  startTime: string;
  endTime: string;
  gameId: string | null;
  eventId: string | null;
  gameName: string | null;
  gameIcon: string | null;
  gameHeroImage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface PaginatedActivities {
  items: Activity[];
  meta: PaginationMeta;
}

export interface ListActivitiesParams {
  page?: number;
  perPage?: number;
  from?: string;
  to?: string;
}

export async function listActivities(params?: ListActivitiesParams) {
  const { data } = await api.get<PaginatedActivities>('/activities', { params });
  return data;
}

export async function getActivity(id: string) {
  const { data } = await api.get<Activity>(`/activities/${id}`);
  return data;
}

export async function createActivity(payload: {
  title?: string;
  description?: string | null;
  startTime: string;
  endTime: string;
  gameId?: string | null;
  eventId?: string | null;
}) {
  const { data } = await api.post<Activity>('/activities', payload);
  return data;
}

export async function updateActivity(id: string, payload: Partial<Activity>) {
  const { data } = await api.patch<Activity>(`/activities/${id}`, payload);
  return data;
}

export async function deleteActivity(id: string) {
  await api.delete(`/activities/${id}`);
}
