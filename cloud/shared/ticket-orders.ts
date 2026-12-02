import type { EventTicketType } from './catalog';

export const MAX_TICKETS_PER_ORDER = 20;

export interface TicketOrder {
  id: string;
  eventId: string;
  eventName: string;
  eventStartDate: string | null;
  createdAt: string;
  tickets: Array<EventTicketType & { quantity: number }>;
}

export interface TicketOrderResult {
  order: TicketOrder;
  created: boolean;
}
