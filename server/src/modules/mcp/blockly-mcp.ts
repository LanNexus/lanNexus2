import type { Request, Response, NextFunction } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { env } from '@/config';
import { db } from '@/db/client';
import { games, servers, serverConfigs } from '@/db/schema';
import { GameResource } from '@/modules/games/games.resource';
import { ServerResource } from '@/modules/servers/servers.resource';
import { getServerLibraryFiles } from '@/modules/library-files/library-file-links.controller';
import { broadcast } from '@/ws';
import { generateHeadlessCode, getHeadlessBlockCatalog, getLaunchVariables } from './blockly-compiler';

const kindSchema = z.enum(['game', 'server']);
const operationSchema = z.enum(['install', 'uninstall', 'prePlay', 'play', 'join', 'stop', 'query']);
type Kind = z.infer<typeof kindSchema>;
type Operation = z.infer<typeof operationSchema>;
type ScriptRow = typeof games.$inferSelect | typeof servers.$inferSelect;
type WorkspaceContext = NonNullable<Parameters<typeof generateHeadlessCode>[1]>;

function parseId(kind: Kind, id: string): string | number {
  if (kind === 'game') return id;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error('Invalid server ID');
  return Number(id);
}

function readTarget(kind: Kind, id: string, operation: Operation): { row: ScriptRow; context: WorkspaceContext } {
  const parsed = parseId(kind, id);
  if (kind === 'game') {
    const row = db.select().from(games).where(eq(games.id, parsed as string)).get();
    if (!row) throw new Error('Game not found');
    const context = operation === 'play' || operation === 'join'
      ? { launchVariables: getLaunchVariables(row.prePlayBlockly) }
      : {};
    return { row, context };
  }
  const row = db.select().from(servers).where(eq(servers.id, parsed as number)).get();
  if (!row) throw new Error('Server not found');
  const configs = db.select({ name: serverConfigs.name, url: serverConfigs.url })
    .from(serverConfigs).where(eq(serverConfigs.serverId, row.id)).all();
  const serverLibraryFiles = getServerLibraryFiles(row.id).map(({ id, name, originalFilename }) => ({ id, name, originalFilename }));
  return { row, context: { serverConfigs: configs, serverConfigFields: row.serverConfigFields ?? [], serverLibraryFiles } };
}

function scriptState(target: { row: ScriptRow; context: WorkspaceContext }, operation: Operation) {
  const workspaceKey = `${operation}Blockly` as 'installBlockly' | 'uninstallBlockly' | 'prePlayBlockly' | 'playBlockly' | 'joinBlockly' | 'stopBlockly' | 'queryBlockly';
  const row = target.row as typeof games.$inferSelect;
  const script = row[operation];
  const workspace = row[workspaceKey];
  const hook = typeof row.id === 'string' && (operation === 'play' || operation === 'join')
    ? { script: row.prePlay, workspace: row.prePlayBlockly }
    : undefined;
  const revision = createHash('sha256').update(JSON.stringify({ script, workspace, context: target.context, hook })).digest('hex');
  return { script, workspace, revision };
}

const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

function assertOperation(kind: Kind, operation?: Operation) {
  if (kind === 'server' && operation === 'join') throw new Error('Join Server is only available for games');
  if (kind === 'server' && operation === 'prePlay') throw new Error('Before Launch is only available for games');
}

function createBlocklyServer(): McpServer {
  const server = new McpServer({ name: 'lannexus-blockly', version: '1.0.0' }, { maxToolInputElements: 10000 });
  server.registerTool('list_block_types', {
    description: 'List available Blockly types, inputs, field names, default serialized states, and connection types for a game or server editor.',
    inputSchema: { kind: kindSchema, operation: operationSchema.optional() },
    annotations: { readOnlyHint: true },
  }, async ({ kind, operation }) => {
    assertOperation(kind, operation);
    return result(getHeadlessBlockCatalog(kind, operation));
  });
  server.registerTool('list_script_targets', {
    description: 'List game or dedicated-server IDs and names. Results are limited to 100 per page.',
    inputSchema: { kind: kindSchema, offset: z.number().int().min(0).default(0) },
  }, async ({ kind, offset }) => result(kind === 'game'
    ? db.select({ id: games.id, name: games.name }).from(games).orderBy(games.id).limit(100).offset(offset).all()
    : db.select({ id: servers.id, name: servers.name, gameId: servers.gameId }).from(servers).orderBy(servers.id).limit(100).offset(offset).all()));

  server.registerTool('get_blockly_script', {
    description: 'Read one saved Blockly workspace and its generated script. Save the returned revision before updating.',
    inputSchema: { kind: kindSchema, id: z.string().min(1).max(100), operation: operationSchema },
  }, async ({ kind, id, operation }) => {
    assertOperation(kind, operation);
    const target = readTarget(kind, id, operation);
    return result({ ...scriptState(target, operation), context: target.context });
  });

  server.registerTool('update_blockly_script', {
    description: 'Replace one saved Blockly workspace. JavaScript is generated using the editor blocks. The expected revision must match the current raw script, hook, and workspace context. Other operations are not regenerated.',
    inputSchema: {
      kind: kindSchema, id: z.string().min(1).max(100), operation: operationSchema,
      expectedRevision: z.string().regex(/^[a-f0-9]{64}$/), workspace: z.record(z.unknown()),
    },
    annotations: { destructiveHint: true, readOnlyHint: false },
  }, async ({ kind, id, operation, expectedRevision, workspace }) => {
    assertOperation(kind, operation);
    const target = readTarget(kind, id, operation);
    if (scriptState(target, operation).revision !== expectedRevision) throw new Error('Script changed; read it again before updating');
    const script = generateHeadlessCode(workspace, target.context, operation);
    if (script.length > 100000) throw new Error('Generated script exceeds 100000 characters');
    const workspaceKey = `${operation}Blockly`;
    const parsed = parseId(kind, id);
    const updated = db.transaction((transaction) => {
      const current = readTarget(kind, id, operation);
      if (scriptState(current, operation).revision !== expectedRevision) throw new Error('Script changed; read it again before updating');
      if (kind === 'game') {
        return transaction.update(games).set({ [operation]: script, [workspaceKey]: workspace })
          .where(eq(games.id, parsed as string)).returning().get();
      }
      return transaction.update(servers).set({ [operation]: script, [workspaceKey]: workspace })
        .where(eq(servers.id, parsed as number)).returning().get();
    });
    if (!updated) throw new Error('Target no longer exists');
    if (kind === 'game') broadcast({ type: 'game:updated', payload: GameResource.make(updated as typeof games.$inferSelect) as never });
    else broadcast({ type: 'server:updated', payload: ServerResource.make(updated as typeof servers.$inferSelect) as never });
    return result(scriptState(readTarget(kind, id, operation), operation));
  });
  return server;
}

export async function handleBlocklyMcp(req: Request, res: Response, next: NextFunction) {
  const token = env.MCP_BLOCKLY_TOKEN;
  if (!token) { res.status(404).end(); return; }
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers.origin) { res.status(403).end(); return; }
  const supplied = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
  const expectedHash = createHash('sha256').update(token).digest();
  const suppliedHash = createHash('sha256').update(supplied).digest();
  if (!timingSafeEqual(expectedHash, suppliedHash)) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(401).end();
    return;
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).end(); return; }
  try {
    const mcp = createBlocklyServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void mcp.close(); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) { next(error); }
}
