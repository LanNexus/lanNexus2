export interface CatalogEntry {
  name: string;
  description: string | null;
  imageUrl?: string;
}

export const DEFAULT_SITE_NAME = 'LanNexus Cloud';

export interface FeaturedGame {
  name: string;
  heroUrl?: string;
  logoUrl?: string;
}

export interface GameIcon {
  name: string;
  imageUrl: string;
}

export interface EventTicketType {
  name: string;
  pricing: 'fixed' | 'pay-what-you-want';
  price: string | null;
}

export function ticketPriceLabel(ticket: EventTicketType) {
  if (ticket.pricing === 'fixed') return ticket.price;
  return ticket.price ? `Pay what you want · Suggested: ${ticket.price}` : 'Free · Pay what you want';
}

export interface CatalogEvent extends CatalogEntry {
  venue?: string | null;
  prices?: string | null;
  ticketTypes?: EventTicketType[];
}

export interface CatalogSite {
  logoUrl?: string;
  slogan?: string;
  description?: string;
  featuredEvent?: { name: string; games: FeaturedGame[] };
  events: Array<CatalogEvent & { id: string; gameIcons: GameIcon[] }>;
}

export interface ScheduledActivity {
  name: string;
  description: string | null;
  startTime?: string;
  endTime?: string;
  gameIcon?: GameIcon;
}

export interface EventSummary extends CatalogEntry {
  id: string;
  venue?: string | null;
  startDate?: string;
  endDate?: string;
  isPast: boolean;
}

export interface ScheduledEvent extends EventSummary {
  prices?: string | null;
  ticketTypes?: EventTicketType[];
  activities: ScheduledActivity[];
  ticketOffer?: { eventId: string; revision: string };
}

export type CatalogBrowseResult =
  | { state: 'private' | 'unpublished' }
  | { state: 'ready'; items: EventSummary[]; unassignedActivities: ScheduledActivity[] };
