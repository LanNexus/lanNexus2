import { eq } from 'drizzle-orm';
import { db } from '../../db/client';
import { agents, servers, type Agent } from '../../db/schema';
import { env } from '../../config';
import { safeFetch } from '../repos/importer/remote-fetch';
import { broadcast } from '../../ws';
import { ROLES } from '../../shared/permissions';
import { agentBaseUrl } from './servers.service';

interface TriggerOptions {
  serverId?: number;
  operation?: 'install' | 'uninstall' | 'start' | 'stop';
  /** State before the optimistic transition, restored on failure. */
  previousStatus?: string;
  previousIsInstalled?: boolean;
}

async function updateAgentStatus(agentId: number, status: 'online' | 'offline'): Promise<void> {
  try {
    const [current] = await db
      .select({ status: agents.status })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);
    if (current?.status === status) return;

    await db
      .update(agents)
      .set({ status, lastSeen: new Date() })
      .where(eq(agents.id, agentId));
    broadcast(
      {
        type: status === 'online' ? 'agent:online' : 'agent:offline',
        payload: { id: agentId },
      },
      { roles: [ROLES.ADMIN] },
    );
  } catch { /* best effort */ }
}

/** Restore the pre-trigger state (or a sensible failure state) on failure. */
async function resetServerOnFailure(options: TriggerOptions): Promise<void> {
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

    await db.update(servers).set(updates).where(eq(servers.id, serverId));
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
 * Fire-and-forget trigger to an agent's HTTP API.
 *
 * Never throws: a connection failure or 5xx marks the agent offline and
 * restores the server's pre-trigger state so get-or-start can fail over.
 * Agents live on the LAN, so private addresses are allowed here.
 */
export async function triggerAgentAction(
  agent: Agent,
  path: string,
  payload: Record<string, unknown>,
  options: TriggerOptions = {},
): Promise<void> {
  try {
    const response = await safeFetch(`${agentBaseUrl(agent)}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      timeoutMs: env.AGENT_HTTP_TIMEOUT_MS,
    });

    // Any response below 5xx proves the agent is reachable.
    if (response.status < 500) {
      await updateAgentStatus(agent.id, 'online');
    }

    if (response.status === 400) {
      // The agent may report that the server is already installed.
      const text = await response.text().catch(() => '');
      if (/already installed/i.test(text)) {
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

    if (response.ok) {
      await response.body?.cancel().catch(() => {});
      return;
    }

    // 4xx: the agent is reachable but rejected the request. 5xx: unhealthy.
    if (response.status >= 500) await updateAgentStatus(agent.id, 'offline');
    await resetServerOnFailure(options);
    await response.body?.cancel().catch(() => {});
  } catch {
    await updateAgentStatus(agent.id, 'offline');
    await resetServerOnFailure(options);
  }
}
