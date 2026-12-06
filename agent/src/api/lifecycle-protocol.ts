import { z } from 'zod';

export const LIFECYCLE_CAPABILITY = 'lifecycle:v1';
export const LIFECYCLE_COMPLETION_CAPABILITY = 'lifecycle:completion:v1';
export const MAX_COMMAND_BYTES = 512 * 1024;
const nullableText = z.string().max(128 * 1024).nullable().optional();
const port = z.number().int().min(1).max(65535).nullable().optional();

/** Wire input retains existing lifecycle payload names. Unknown fields fail closed. */
export const lifecycleInputSchema = z.object({
  game_server_id: z.number().int().positive(),
  game_id: z.string().max(255).optional(),
  game_name: z.string().max(255).optional(),
  game_type: z.string().max(255).optional(),
  gamedig_type: z.string().max(255).nullable().optional(),
  query_port: port,
  server_port: port,
  executable: nullableText,
  archive: z.string().url().max(8192).nullable().optional(),
  archive_checksum: z.string().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  steam_app_id: z.string().regex(/^[1-9][0-9]{0,9}$/).nullable().optional(),
  max_players: z.number().int().min(0).max(1_000_000).nullable().optional(),
  server_config: z.unknown().optional(),
  recon_port: port,
  recon_password: z.string().max(255).nullable().optional(),
  library_files: z.array(z.object({
    id: z.number().int().positive(),
    downloadUrl: z.string().max(8192),
    originalFilename: z.string().min(1),
  }).strict()).optional(),
  pid: z.number().int().positive().nullable().optional(),
  install_script: nullableText,
  uninstall_script: nullableText,
  play_script: nullableText,
  stop_script: nullableText,
  install_blockly: z.unknown().optional(),
  uninstall_blockly: z.unknown().optional(),
  play_blockly: z.unknown().optional(),
  stop_blockly: z.unknown().optional(),
}).strict();

export const lifecycleCommandSchema = z.object({
  version: z.literal(1),
  commandId: z.string().uuid(),
  agentId: z.number().int().positive(),
  serverId: z.number().int().positive(),
  operation: z.enum(['install', 'uninstall', 'start', 'stop']),
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  input: lifecycleInputSchema,
}).strict().superRefine((command, ctx) => {
  if (command.input.game_server_id !== command.serverId ||
      command.expiresAt <= command.issuedAt || command.expiresAt - command.issuedAt > 60_000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid command identity or lifetime' });
  }
  try {
    if (Buffer.byteLength(JSON.stringify(command)) > MAX_COMMAND_BYTES) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Command exceeds size limit' });
    }
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Command must contain serializable JSON' });
  }
});

export type LifecycleInput = z.infer<typeof lifecycleInputSchema>;
export type LifecycleCommand = z.infer<typeof lifecycleCommandSchema>;
export interface LifecycleAckResult {
  accepted: boolean;
  code?: string;
  message?: string;
}
export type LifecycleCommandHandler = (command: LifecycleCommand) => Promise<LifecycleAckResult>;
