import { eq } from 'drizzle-orm';
import { db } from '../../db/client';
import { servers, serverReadiness, type Agent } from '../../db/schema';
import { env } from '../../config';
import { broadcast } from '../../ws';
import { deliverAgentCommand } from '@/ws/agent-commands';
import { logger } from '@/shared/utils/logger';

const REJECTION_CODES = new Set([
  'INVALID_INPUT', 'COMMAND_TOO_LARGE', 'EXECUTION_DISABLED', 'COMMAND_EXPIRED', 'BUSY',
  'BACKEND_UNAVAILABLE', 'SHUTTING_DOWN', 'INSECURE_TRANSPORT', 'INVALID_COMMAND',
  'OWNER_UNCONFIRMED', 'WRONG_AGENT', 'EXPIRED', 'COMMAND_CONFLICT', 'ALREADY_RUNNING',
  'ALREADY_STARTING', 'CAPACITY', 'QUEUE_FULL', 'JOURNAL_CAPACITY', 'STORAGE_UNAVAILABLE',
  'ALREADY_INSTALLED',
]);

interface TriggerOptions {
  /** A readiness timeout is already stopping; late failures must not rewrite it. */
  preserveStateOnFailure?: boolean;
  failureGuard?: { agentId: number | null; status: string; pid: number | null; attemptId?: string };
  serverId?: number;
  operation?: 'install' | 'uninstall' | 'start' | 'stop';
  /** State before the optimistic transition, restored on failure. */
  previousStatus?: string;
  previousIsInstalled?: boolean;
}

/** Restore the pre-trigger state (or a sensible failure state) on failure. */
async function resetServerOnFailure(options: TriggerOptions): Promise<void> {
  if (options.preserveStateOnFailure) return;
  const { serverId, operation, previousStatus, previousIsInstalled } = options;
  if (!serverId || !operation) return;

  try {
    const updates: Partial<typeof servers.$inferInsert> = {};
    if (operation === 'install') {
      updates.installStatus = 'failed';
      updates.isInstalled = previousIsInstalled ?? false;
    } else if (operation === 'start') {
      updates.status = previousStatus ?? 'stopped';
    } else if (operation === 'stop') {
      updates.status = previousStatus ?? 'running';
    } else if (operation === 'uninstall') {
      updates.isInstalled = previousIsInstalled ?? true;
    }

    if (Object.keys(updates).length === 0) return;

    const changed = db.transaction((tx) => {
      const guard = options.failureGuard;
      if (guard) {
        const current = tx.select().from(servers).where(eq(servers.id, serverId)).get();
        if (!current || current.status !== guard.status || current.agentId !== guard.agentId || current.pid !== guard.pid) return false;
        if (guard.attemptId) {
          const durable = tx.select().from(serverReadiness).where(eq(serverReadiness.serverId, serverId)).get();
          if (durable?.attemptId !== guard.attemptId) return false;
        }
      }
      tx.update(servers).set(updates).where(eq(servers.id, serverId)).run();
      return true;
    });
    if (!changed) return;
    broadcast({
      type: 'server:status',
      payload: {
        id: serverId,
        ...(updates.installStatus !== undefined ? { installStatus: updates.installStatus } : {}),
        ...(updates.status !== undefined ? { status: updates.status } : {}),
        ...(updates.isInstalled !== undefined ? { isInstalled: updates.isInstalled } : {}),
      },
    });
  } catch { /* best effort */ }
}

/**
 * Deliver on one authenticated socket only; never fall back to HTTP or replay.
 * Lost acknowledgments may mean execution started, so do not roll back or mark offline.
 */
export async function triggerAgentAction(
  agent: Agent,
  path: string,
  payload: Record<string, unknown>,
  options: TriggerOptions = {},
): Promise<void> {
  let diagnostic: { agentId: number; serverId?: number; operation?: TriggerOptions['operation'] } = { agentId: agent.id };
  try {
    const match = /^\/game-servers\/(\d+)\/(install|uninstall|start|stop)$/.exec(path);
    const serverId = options.serverId ?? Number(match?.[1]);
    const operation = options.operation ?? match?.[2] as TriggerOptions['operation'];
    if (!Number.isSafeInteger(serverId) || serverId <= 0 || !operation) {
      logger.warn('Lifecycle command rejected', { ...diagnostic, code: 'INVALID_INPUT' });
      await resetServerOnFailure(options);
      return;
    }
    diagnostic = { agentId: agent.id, serverId, operation };
    const result = await deliverAgentCommand(agent.id, serverId, operation, payload, env.AGENT_HTTP_TIMEOUT_MS);
    if (result.status === 'rejected') {
      logger.warn('Lifecycle command rejected', {
        ...diagnostic,
        code: result.code !== undefined && REJECTION_CODES.has(result.code) ? result.code : 'UNKNOWN_REJECTION',
      });
      if (result.code === 'ALREADY_INSTALLED' && operation === 'install') {
        if (options.serverId) {
          await db
            .update(servers)
            .set({ isInstalled: true, installStatus: 'idle' })
            .where(eq(servers.id, options.serverId));
          broadcast({
            type: 'server:status',
            payload: { id: options.serverId, isInstalled: true, installStatus: 'idle' },
          });
        }
        return;
      }
    }

    if (result.status === 'unavailable') logger.warn('Lifecycle command unavailable', diagnostic);
    if (result.status === 'ambiguous') logger.warn('Lifecycle command acknowledgment ambiguous; execution may have started; no reset or retry', diagnostic);

    if (result.status === 'rejected' || result.status === 'unavailable') await resetServerOnFailure(options);
  } catch {
    logger.warn('Lifecycle command delivery threw', diagnostic);
    await resetServerOnFailure(options);
  }
}
