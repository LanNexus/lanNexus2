import { z } from 'zod';

export const startSessionSchema = z.object({});
export type StartSessionInput = z.infer<typeof startSessionSchema>;

export const endSessionSchema = z.object({});
export type EndSessionInput = z.infer<typeof endSessionSchema>;

export const listSessionsQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  mode: z.enum(['active']).optional(),
});
export type ListSessionsQuery = z.infer<typeof listSessionsQuerySchema>;

export const listGameSessionsQuerySchema = z.object({
  active: z.coerce.boolean().optional(),
});
export type ListGameSessionsQuery = z.infer<typeof listGameSessionsQuerySchema>;
