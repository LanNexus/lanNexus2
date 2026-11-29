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
  events: Array<CatalogEvent & { gameIcons: GameIcon[] }>;
}

export interface ScheduledActivity {
  name: string;
  description: string | null;
  startTime?: string;
  endTime?: string;
  gameIcon?: GameIcon;
}

export interface ScheduledEvent extends CatalogEvent {
  startDate?: string;
  endDate?: string;
  activities: ScheduledActivity[];
}

export type CatalogBrowseResult =
  | { state: 'private' | 'unpublished' }
  | { state: 'ready'; items: ScheduledEvent[]; unassignedActivities: ScheduledActivity[] };
