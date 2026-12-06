import { and, eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { servers } from '@/db/schema';
import { ConflictError } from '@/shared/errors';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type PortAssignment = {
  id?: number;
  gameId: string;
  agentId: number | null;
  serverPort: number | null;
  queryPort: number | null;
};

export function assertServerPortsAvailable(
  tx: Transaction,
  assignment: PortAssignment,
  gameQueryPort: number | null,
): void {
  if (assignment.agentId === null) return;
  const ports = new Set([assignment.serverPort ?? gameQueryPort, assignment.queryPort ?? gameQueryPort].filter(
    (port): port is number => port !== null,
  ));
  if (ports.size === 0) return;
  const others = tx.select().from(servers).where(and(
    eq(servers.gameId, assignment.gameId), eq(servers.agentId, assignment.agentId),
  )).all();
  for (const other of others) {
    if (other.id === assignment.id) continue;
    const otherPorts = [other.serverPort ?? gameQueryPort, other.queryPort ?? gameQueryPort];
    const conflict = otherPorts.find(port => port !== null && ports.has(port));
    if (conflict !== undefined) {
      throw new ConflictError(`Port ${conflict} is already used by another server for this game on that agent`);
    }
  }
}