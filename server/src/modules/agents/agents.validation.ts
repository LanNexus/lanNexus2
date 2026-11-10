import { z } from 'zod';

export const AGENT_STATUSES = ['online', 'offline'] as const;
export const AGENT_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export const createAgentSchema = z.object({
  name: z.string().min(1).max(255),
  os: z.string().min(1).max(100),
  hostname: z.string().min(1).max(255).nullable().optional(),
  ip: z.string().min(1).max(255),
  // Port the agent's HTTP API listens on. Falls back to AGENT_API_PORT.
  apiPort: z.coerce.number().int().min(1).max(65535).nullable().optional(),
  status: z.enum(AGENT_STATUSES).default('offline'),
  version: z.string().min(1).max(50).nullable().optional(),
});

// Self-registration payload sent by an agent on first contact. The token is
// supplied out-of-band in the Authorization header, never in the body or the
// query string.
export const registerAgentSchema = z.object({
  name: z.string().min(1).max(255),
  os: z.string().min(1).max(100),
  hostname: z.string().min(1).max(255).nullable().optional(),
  // Agents report their LAN address; hostnames are not accepted because the
  // central server calls back the agent at this address.
  ip: z.string().ip().optional(),
  apiPort: z.coerce.number().int().min(1).max(65535).nullable().optional(),
  version: z.string().min(1).max(50).nullable().optional(),
});

export const updateAgentSchema = createAgentSchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  { message: 'At least one field must be provided' },
);

export const listAgentsSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(255).optional(),
  status: z.enum(AGENT_STATUSES).optional(),
});

export const createAgentLogSchema = z.object({
  level: z.enum(AGENT_LOG_LEVELS).default('info'),
  message: z.string().min(1).max(10_000),
});

export const listAgentLogsSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().max(100).optional(),
  level: z.enum(AGENT_LOG_LEVELS).optional(),
});

export type CreateAgentInput = z.infer<typeof createAgentSchema>;
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;
export type RegisterAgentInput = z.infer<typeof registerAgentSchema>;
export type ListAgentsQuery = z.infer<typeof listAgentsSchema>;
export type CreateAgentLogInput = z.infer<typeof createAgentLogSchema>;
export type ListAgentLogsQuery = z.infer<typeof listAgentLogsSchema>;
