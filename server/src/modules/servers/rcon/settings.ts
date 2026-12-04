import type { Request, Response } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { serverRcon, servers } from '@/db/schema';
import { BadRequestError, NotFoundError } from '@/shared/errors';
import { parseServerId } from '@/modules/servers/parse-id';
import { getRconProtocol, listRconProtocols } from './protocols';

export const rconSettingsSchema = z.object({
  protocol: z.string().min(1).max(64),
  port: z.number().int().min(1).max(65535),
  password: z.string().min(1).max(255).refine((value) => !value.includes('\0')).nullable().optional(),
}).strict();

function existingServer(req: Request) {
  const id = parseServerId(String(req.params.id));
  if (!db.select({ id: servers.id }).from(servers).where(eq(servers.id, id)).get()) {
    throw new NotFoundError('Server not found');
  }
  return id;
}

function settingsFor(id: number) {
  const row = db.select().from(serverRcon).where(eq(serverRcon.serverId, id)).get();
  return {
    protocol: row?.protocol ?? null,
    port: row?.port ?? null,
    hasPassword: !!row?.password,
    protocols: listRconProtocols(),
  };
}

export async function getRconSettings(req: Request) {
  return settingsFor(existingServer(req));
}

export async function getRconStatus(req: Request) {
  const row = db.select().from(serverRcon).where(eq(serverRcon.serverId, existingServer(req))).get();
  return { configured: !!row?.password && !!getRconProtocol(row.protocol) };
}

export async function updateRconSettings(req: Request) {
  const id = existingServer(req);
  const input = req.body as z.infer<typeof rconSettingsSchema>;
  if (!getRconProtocol(input.protocol)) throw new BadRequestError('Unsupported RCON protocol');
  db.insert(serverRcon).values({ serverId: id, protocol: input.protocol, port: input.port, password: input.password ?? null })
    .onConflictDoUpdate({
      target: serverRcon.serverId,
      set: {
        protocol: input.protocol,
        port: input.port,
        password: input.password !== undefined ? input.password : sql`case when ${serverRcon.protocol} = excluded.protocol then ${serverRcon.password} else null end`,
      },
    }).run();
  return settingsFor(id);
}

export async function deleteRconSettings(req: Request, res: Response) {
  db.delete(serverRcon).where(eq(serverRcon.serverId, existingServer(req))).run();
  res.status(204);
}