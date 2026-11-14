import { describe, expect, test } from 'bun:test';
import { lifecycleCommandSchema } from './lifecycle-protocol';

const command = () => ({
  version: 1, commandId: crypto.randomUUID(), agentId: 1, serverId: 2,
  operation: 'start', issuedAt: 1000, expiresAt: 16000,
  input: { game_server_id: 2, executable: 'server', server_port: 27015, play_script: null },
});

describe('lifecycle command wire validation', () => {
  test('accepts bounded v1 lifecycle input', () => {
    expect(lifecycleCommandSchema.safeParse(command()).success).toBe(true);
  });
  test('rejects mismatched server identities, unsupported operations and invalid versions', () => {
    expect(lifecycleCommandSchema.safeParse({ ...command(), serverId: 3 }).success).toBe(false);
    expect(lifecycleCommandSchema.safeParse({ ...command(), operation: 'shell' }).success).toBe(false);
    expect(lifecycleCommandSchema.safeParse({ ...command(), version: 2 }).success).toBe(false);
    expect(lifecycleCommandSchema.safeParse({ ...command(), agentId: 0 }).success).toBe(false);
  });
  test('rejects excess lifetime and malformed payload fields', () => {
    expect(lifecycleCommandSchema.safeParse({ ...command(), expiresAt: 1000 }).success).toBe(false);
    expect(lifecycleCommandSchema.safeParse({ ...command(), expiresAt: 62000 }).success).toBe(false);
    for (const input of [
      { game_server_id: 2, server_port: 65536 },
      { game_server_id: 2, pid: -1 },
      { game_server_id: 2, arbitrary: 'unknown' },
      { game_server_id: 2, play_script: 'a'.repeat(128 * 1024 + 1) },
    ]) expect(lifecycleCommandSchema.safeParse({ ...command(), input }).success).toBe(false);
  });
});
