import { lifecycleCommandSchema, type LifecycleCommand, type LifecycleAckResult } from '../api/lifecycle-protocol';
export const executionCommandSchema = lifecycleCommandSchema;
export type ExecutionCommand = LifecycleCommand;
export type CommandAcceptance = LifecycleAckResult;

export function hasMeaningfulBlockly(value: unknown): boolean {
  if (!value) return false;
  if (typeof value === 'string') {
    if (!value.trim()) return false;
    try { return hasMeaningfulBlockly(JSON.parse(value)); } catch { return true; }
  }
  if (Array.isArray(value)) return value.some(hasMeaningfulBlockly);
  if (typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.type === 'string' && record.type !== 'start_block') return true;
  return Object.values(record).some(entry => typeof entry === 'object' && hasMeaningfulBlockly(entry));
}

export function commandExpired(command: ExecutionCommand): boolean {
  const now = Date.now();
  return command.expiresAt <= now || command.issuedAt > now + 30_000 || command.expiresAt <= command.issuedAt;
}
