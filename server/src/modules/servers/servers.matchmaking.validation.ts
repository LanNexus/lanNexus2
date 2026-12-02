import { z } from 'zod';
import { SERVER_STATUSES } from '@/modules/servers/servers.validation';

export const matchmakingGameParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const matchmakingConnectionParamsSchema = matchmakingGameParamsSchema.extend({
  serverId: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive().safe()),
});
export const matchmakingListQuerySchema = z.object({
  page: z.coerce.number().int().positive().safe().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
  status: z.enum(SERVER_STATUSES).optional(),
}).strict();
export const matchmakingConnectionQuerySchema = z.object({}).strict();
export const matchmakingConnectionSchema = z.object({
  gameId: z.string().uuid(),
  serverId: z.number().int().positive().safe(),
  ipAddress: z.string().ip(),
  serverPort: z.number().int().min(1).max(65535),
  connect: z.string(),
  joinLink: z.string().max(2048).optional(),
  currentPlayers: z.number().int().nonnegative().safe(),
  maxPlayers: z.number().int().nonnegative().safe(),
  queriedAt: z.string().datetime(),
  verified: z.literal(true),
}).strict();
export type MatchmakingGameParams = z.infer<typeof matchmakingGameParamsSchema>;
export type MatchmakingConnectionParams = z.infer<typeof matchmakingConnectionParamsSchema>;
export type MatchmakingListQuery = z.infer<typeof matchmakingListQuerySchema>;
export type MatchmakingConnectionQuery = z.infer<typeof matchmakingConnectionQuerySchema>;
export type MatchmakingConnection = z.infer<typeof matchmakingConnectionSchema>;
