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

export const trackingMessageSchema = z.object({
  type: z.enum(['tracking:start', 'tracking:heartbeat', 'tracking:stop']),
  payload: z.object({
    runId: z.string().uuid(),
    gameId: z.string().min(1).max(64),
  }).strict(),
}).strict();
export type TrackingMessage = z.infer<typeof trackingMessageSchema>;

export const sessionsSubscriptionSchema = z.object({
  type: z.literal('sessions:subscribe'),
  payload: listSessionsQuerySchema.strict(),
}).strict();
