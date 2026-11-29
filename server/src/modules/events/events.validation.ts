import { z } from 'zod';
import { cleanPrice, isFreePrice, normalizeTicketPrice, ticketPricingModes } from '@/modules/events/events.pricing';

const datetimeSchema = z.string().refine(
  (val) => !isNaN(new Date(val).getTime()),
  { message: 'Invalid date or time' },
);

const optionalDetails = (maxLength: number) => z.preprocess(
  value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : value,
  z.string().trim().max(maxLength).transform(value => value || null).nullable().optional(),
);

const ticketTypeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  pricing: z.enum(ticketPricingModes),
  price: z.preprocess(
    value => typeof value === 'string' || typeof value === 'number' ? cleanPrice(String(value)) : value,
    z.string().max(100).nullable().optional(),
  ),
}).strict().refine(ticket => ticket.pricing !== 'fixed' || Boolean(ticket.price), {
  message: 'Enter a price for fixed-price tickets.',
  path: ['price'],
}).refine(ticket => ticket.pricing === 'fixed' || !ticket.price || isFreePrice(ticket.price) ||
  (/^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(ticket.price) && Number.isFinite(Number(ticket.price)) && Number(ticket.price) >= 0), {
  message: 'Enter a nonnegative number for the suggested price, or leave it blank.',
  path: ['price'],
}).transform(ticket => ({ ...ticket, price: normalizeTicketPrice(ticket.pricing, ticket.price) }));

const ticketTypesSchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}, ticketTypeSchema.array().max(20).optional());

const eventBaseSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(5000).nullable().optional(),
  venue: optionalDetails(500),
  prices: optionalDetails(1000),
  ticketTypes: ticketTypesSchema,
  logoUrl: z.null().optional(),
  startDate: datetimeSchema,
  endDate: datetimeSchema,
});

export const createEventSchema = eventBaseSchema.refine(
  (data) => new Date(data.endDate) >= new Date(data.startDate),
  { message: 'End date must be on or after start date', path: ['endDate'] },
);

export const updateEventSchema = eventBaseSchema.partial().refine(
  (data) => {
    if (data.startDate && data.endDate) {
      return new Date(data.endDate) >= new Date(data.startDate);
    }
    return true;
  },
  { message: 'End date must be on or after start date', path: ['endDate'] },
);

export const listEventsSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
});

export type CreateEventInput = z.infer<typeof createEventSchema>;
export type UpdateEventInput = z.infer<typeof updateEventSchema>;
export type ListEventsQuery = z.infer<typeof listEventsSchema>;
export type EventTicketType = z.infer<typeof ticketTypeSchema>;
