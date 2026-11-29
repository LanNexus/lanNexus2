import { Resource } from '../../shared/resources/resource';
import type { Event } from '../../db/schema';
import { eventPricing } from '@/modules/events/events.pricing';

interface EventData extends Event {
  activityCount?: number;
}

export class EventResource extends Resource<EventData> {
  toArray() {
    return {
      id: this.data.id,
      name: this.data.name,
      description: this.data.description,
      venue: this.data.venue,
      ...eventPricing(this.data.prices, this.data.ticketTypes),
      logoUrl: this.data.logoUrl,
      startDate: this.data.startDate,
      endDate: this.data.endDate,
      activityCount: this.data.activityCount ?? 0,
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}
