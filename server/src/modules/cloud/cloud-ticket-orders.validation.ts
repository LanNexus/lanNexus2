import { z } from 'zod';
import { displayNameSchema, usernameSchema } from '@lannexus/cloud-identity';

export const CLOUD_ORDER_PAGE_SIZE = 100;
export const CLOUD_EVENT_ORDER_LIMIT = 10_000;

const order = z.object({
  id: z.string().uuid(),
  username: usernameSchema,
  displayName: displayNameSchema,
  createdAt: z.string().datetime({ precision: 3 }),
  tickets: z.object({
    name: z.string().min(1).max(120),
    pricing: z.enum(['fixed', 'pay-what-you-want']),
    price: z.string().max(100).nullable(),
    quantity: z.number().int().min(1).max(20),
  }).strict().array().min(1).max(20).refine(tickets =>
    tickets.reduce((total, ticket) => total + ticket.quantity, 0) <= 20,
  ),
}).strict();

export const cloudTicketOrdersPage = z.object({
  eventId: z.string().uuid(),
  items: order.array().max(CLOUD_ORDER_PAGE_SIZE),
  nextCursor: z.string().uuid().nullable(),
}).strict();
export type CloudTicketOrder = z.infer<typeof order>;
