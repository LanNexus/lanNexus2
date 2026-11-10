import { z } from 'zod';

// Accept a hostname or IP (v4/v6). Reject URLs, credentials, paths, and ports.
export const hostSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(
    /^(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*|\d{1,3}(\.\d{1,3}){3})$/,
    'host must be a hostname or IP address',
  );

export const queryTuning = {
  port: z.coerce.number().int().min(1).max(65535).optional(),
  socketTimeout: z.coerce.number().int().min(100).max(30_000).optional(),
  attemptTimeout: z.coerce.number().int().min(500).max(60_000).optional(),
  maxRetries: z.coerce.number().int().min(1).max(5).optional(),
};

const tuning = queryTuning;

/** Ad-hoc query of any game server by type + host + optional port. */
export const queryGameServerSchema = z.object({
  type: z.string().min(1).max(64),
  host: hostSchema,
  ...tuning,
});
export type QueryGameServerInput = z.infer<typeof queryGameServerSchema>;

/** Per-game status query — type comes from the game record, host from the query. */
export const gameStatusQuerySchema = z.object({
  host: hostSchema,
  ...tuning,
});
export type GameStatusQueryInput = z.infer<typeof gameStatusQuerySchema>;
