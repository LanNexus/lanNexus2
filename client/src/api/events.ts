import { api } from './axios';

export interface EventTicketType {
  name: string;
  pricing: 'fixed' | 'pay-what-you-want';
  price: string | null;
}

export interface Event {
  id: string;
  name: string;
  description: string | null;
  venue: string | null;
  prices: string | null;
  ticketTypes: EventTicketType[];
  logoUrl: string | null;
  startDate: string;
  endDate: string;
  activityCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface PaginatedEvents {
  items: Event[];
  meta: PaginationMeta;
}

export interface ListEventsParams {
  page?: number;
  perPage?: number;
}

export async function listEvents(params?: ListEventsParams) {
  const { data } = await api.get<PaginatedEvents>('/events', { params });
  return data;
}

export async function getEvent(id: string) {
  const { data } = await api.get<Event>(`/events/${id}`);
  return data;
}

export interface CloudEventTicketOrders {
  configured: boolean;
  syncedAt: string | null;
  items: Array<{
    id: string;
    username: string;
    displayName: string;
    createdAt: string;
    tickets: Array<EventTicketType & { quantity: number }>;
  }>;
  meta: PaginationMeta;
}

export async function listCloudEventTicketOrders(eventId: string, page: number) {
  const { data } = await api.get<CloudEventTicketOrders>(`/events/${eventId}/ticket-orders`, { params: { page } });
  return data;
}

export async function syncCloudEventTicketOrders(eventId: string) {
  await api.post(`/events/${eventId}/ticket-orders/sync`, {});
}

export interface CreateEventPayload {
  name: string;
  description?: string | null;
  venue?: string | null;
  prices?: string | null;
  ticketTypes?: EventTicketType[];
  startDate: string;
  endDate: string;
}

export type UpdateEventPayload = Partial<CreateEventPayload> & { logoUrl?: null };

function eventFormData(payload: Partial<CreateEventPayload>, logo: File) {
  const form = new FormData();
  for (const field of ['name', 'description', 'venue', 'prices', 'startDate', 'endDate'] as const) {
    const value = payload[field];
    if (value !== undefined) form.append(field, value ?? '');
  }
  if (payload.ticketTypes !== undefined) form.append('ticketTypes', JSON.stringify(payload.ticketTypes));
  form.append('logo', logo);
  return form;
}

export async function createEvent(payload: CreateEventPayload, logo?: File) {
  const { data } = logo
    ? await api.postForm<Event>('/events', eventFormData(payload, logo))
    : await api.post<Event>('/events', payload);
  return data;
}

export async function updateEvent(id: string, payload: UpdateEventPayload, logo?: File) {
  const { data } = logo
    ? await api.patchForm<Event>(`/events/${id}`, eventFormData(payload, logo))
    : await api.patch<Event>(`/events/${id}`, payload);
  return data;
}

export async function deleteEvent(id: string) {
  await api.delete(`/events/${id}`);
}

export async function getEventActivities(id: string) {
  const { data } = await api.get<{ id: string; title: string; description: string | null; startTime: string; endTime: string; gameId: string | null; eventId: string | null }[]>(`/events/${id}/activities`);
  return data;
}

export interface EventMember {
  id: number;
  userId: number;
  displayName: string | null;
  email: string | null;
  role: string;
  avatarOptions: Record<string, unknown> | null;
  joinedAt: string;
}

export interface EventUser {
  id: number;
  displayName: string | null;
  email: string | null;
  role: string;
  avatarOptions: Record<string, unknown> | null;
}

export async function listEventMembers(eventId: string) {
  const { data } = await api.get<EventMember[]>(`/event-members/events/${eventId}/members`);
  return data;
}

export async function joinEvent(eventId: string) {
  await api.post(`/event-members/events/${eventId}/join`);
}

export async function leaveEvent(eventId: string) {
  await api.delete(`/event-members/events/${eventId}/leave`);
}

export async function addEventMember(eventId: string, userId: number) {
  const { data } = await api.post<EventMember>(`/event-members/events/${eventId}/members`, { userId });
  return data;
}

export async function removeEventMember(eventId: string, userId: number) {
  await api.delete(`/event-members/events/${eventId}/members/${userId}`);
}

export async function getMyEvents() {
  const { data } = await api.get<Event[]>('/event-members/my-events');
  return data;
}

export async function searchEventUsers(eventId: string, query: string) {
  const { data } = await api.get<EventUser[]>(`/event-members/events/${eventId}/users`, {
    params: { q: query },
  });
  return data;
}
