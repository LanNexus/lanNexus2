import type { EventTicketType } from '@/modules/events/events.validation';

export const ticketPricingModes = ['fixed', 'pay-what-you-want'] as const;

export function cleanPrice(value?: string | null) {
  return value?.replaceAll('$', '').trim() || null;
}

export function isFreePrice(value: string) {
  return /^free$/i.test(value) || Number(value) === 0;
}

export function normalizeTicketPrice(pricing: typeof ticketPricingModes[number], price?: string | null) {
  const cleaned = cleanPrice(price);
  if (!cleaned || !isFreePrice(cleaned)) return cleaned;
  return pricing === 'fixed' ? 'Free' : null;
}

export function eventPricing(prices: string | null, ticketTypes: EventTicketType[] | null) {
  return {
    prices: cleanPrice(prices),
    ticketTypes: (ticketTypes ?? []).map(ticket => ({
      ...ticket,
      price: normalizeTicketPrice(ticket.pricing, ticket.price),
    })),
  };
}
