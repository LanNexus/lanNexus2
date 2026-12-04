import { z } from 'zod';
import { CONFIG_CONTENT_MAX_BYTES } from '@/modules/servers/servers.config-content-limits';
import { serverConfigFieldsSchema, serverConfigSchema } from '@/modules/servers/servers.config';
import { hostSchema, queryTuning } from '../query/query.validation';

export const SERVER_STATUSES = ['stopped', 'starting', 'running', 'stopping'] as const;
export const SERVER_INSTALL_STATUSES = ['idle', 'installing', 'failed'] as const;
export const serverDescriptionSchema = z.string().trim().max(2000).nullable()
  .transform((description) => description || null).optional();

export const updateConfigContentSchema = z.object({
  content: z.string().max(CONFIG_CONTENT_MAX_BYTES)
    .refine((content) => Buffer.byteLength(content, 'utf8') <= CONFIG_CONTENT_MAX_BYTES, {
      message: 'Config exceeds the 10 MiB editing limit',
    }),
  revision: z.string().length(64).regex(/^[a-fA-F0-9]{64}$/),
}).strict();
export type UpdateConfigContentInput = z.infer<typeof updateConfigContentSchema>;

// Accepts only local server archive paths (e.g. /uploads/servers/archives/abc.zip)
const archiveUrlSchema = z.string().regex(/^\/uploads\/servers\/archives\/[a-zA-Z0-9_-]+\.zip$/);
export const steamAppIdSchema = z.string().regex(/^[1-9][0-9]{0,9}$/);

const scriptFields = {
  // Nullable so a cleared script is persisted as NULL (undefined would mean
  // "leave unchanged" on update, making it impossible to clear a script).
  install: z.string().max(100_000).nullable().optional(),
  uninstall: z.string().max(100_000).nullable().optional(),
  play: z.string().max(100_000).nullable().optional(),
  stop: z.string().max(100_000).nullable().optional(),
  query: z.string().max(100_000).nullable().optional(),
  installBlockly: z.record(z.unknown()).optional(),
  uninstallBlockly: z.record(z.unknown()).optional(),
  playBlockly: z.record(z.unknown()).optional(),
  stopBlockly: z.record(z.unknown()).optional(),
  queryBlockly: z.record(z.unknown()).optional(),
};

export const createServerSchema = z.object({
  // Optional: a blank name is derived from the linked game ("<Game> Server").
  name: z.string().max(255).optional(),
  description: serverDescriptionSchema,
  gameId: z.string().min(1).max(64),
  agentId: z.coerce.number().int().positive().nullable().optional(),
  archive: archiveUrlSchema.optional(),
  archiveChecksum: z.string().max(128).optional(),
  executable: z.string().min(1).max(255).optional(),
  steamAppId: steamAppIdSchema.nullable().optional(),
  gamedigType: z.string().min(1).max(64).nullable().optional(),
  queryPort: z.coerce.number().int().min(1).max(65535).optional(),
  serverPort: z.coerce.number().int().min(1).max(65535).optional(),
  maxPlayers: z.coerce.number().int().positive().optional(),
  serverConfig: serverConfigSchema.nullable().optional(),
  serverConfigFields: serverConfigFieldsSchema.nullable().optional(),
  status: z.enum(SERVER_STATUSES).optional(),
  installStatus: z.enum(SERVER_INSTALL_STATUSES).optional(),
  isInstalled: z.boolean().optional(),
  pid: z.coerce.number().int().positive().nullable().optional(),
  currentPlayers: z.coerce.number().int().min(0).optional(),
  autoStart: z.boolean().optional(),
  ...scriptFields,
});

export const updateServerSchema = createServerSchema
  .partial()
  .extend({ recoverFromAgentId: z.number().int().positive().nullable().optional() })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  })
  .refine(({ agentId, recoverFromAgentId }) =>
    recoverFromAgentId === undefined || (agentId !== undefined && agentId !== recoverFromAgentId), {
    path: ['agentId'],
    message: 'Choose a different agent or unassign the server to recover a lost host',
  });

export const updateServerConfigSchema = z.object({ serverConfig: serverConfigSchema }).strict();
export type UpdateServerConfigInput = z.infer<typeof updateServerConfigSchema>;

export const listServersSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
  gameId: z.string().max(64).optional(),
  agentId: z.coerce.number().int().positive().optional(),
  status: z.enum(SERVER_STATUSES).optional(),
});

// Agents report status only for servers assigned to them; the assignment is
// never taken from the request body.
export const installStatusSchema = z.object({
  isInstalled: z.boolean(),
  installStatus: z.enum(SERVER_INSTALL_STATUSES).optional(),
  completedCommandId: z.string().uuid().optional(),
  failedCommandId: z.string().uuid().optional(),
});

export const runStatusSchema = z.object({
  status: z.enum(SERVER_STATUSES),
  completedCommandId: z.string().uuid().optional(),
  failedCommandId: z.string().uuid().optional(),
  currentPlayers: z.coerce.number().int().min(0).optional(),
  maxPlayers: z.coerce.number().int().positive().optional(),
  pid: z.coerce.number().int().positive().nullable().optional(),
});

export const heartbeatSchema = z.object({
  currentPlayers: z.coerce.number().int().min(0).optional(),
  status: z.enum(SERVER_STATUSES).optional(),
});

export const serverStatusQuerySchema = z.object({
  host: hostSchema.optional(),
  ...queryTuning,
});

export const uploadConfigSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).optional(),
});

export type CreateServerInput = z.infer<typeof createServerSchema>;
export type UpdateServerInput = z.infer<typeof updateServerSchema>;
export type ListServersQuery = z.infer<typeof listServersSchema>;
export type InstallStatusInput = z.infer<typeof installStatusSchema>;
export type RunStatusInput = z.infer<typeof runStatusSchema>;
export type HeartbeatInput = z.infer<typeof heartbeatSchema>;
export type ServerStatusQuery = z.infer<typeof serverStatusQuerySchema>;
export type UploadConfigInput = z.infer<typeof uploadConfigSchema>;
