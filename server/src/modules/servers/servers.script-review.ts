import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { libraryFiles, serverConfigs, serverLibraryFiles, serverScriptReviews, servers } from '@/db/schema';
import { generateHeadlessCode } from '@/modules/mcp/blockly-compiler';
import { BadRequestError, ConflictError, NotFoundError } from '@/shared/errors';
import { broadcast } from '@/ws';
import { parseServerId } from './parse-id';
import { ServerResource } from './servers.resource';

export const scriptReviewOperations = ['install', 'uninstall', 'play', 'stop', 'query'] as const;
type Operation = typeof scriptReviewOperations[number];
type Context = NonNullable<Parameters<typeof generateHeadlessCode>[1]>;
type Reference = { blockId: string | null; kind: 'library' | 'config'; value: unknown };

export const repairScriptSchema = z.object({
  operation: z.enum(scriptReviewOperations),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  mappings: z.array(z.object({ blockId: z.string().min(1).max(1024), value: z.string().min(1).max(1024) }).strict()).max(1000),
  acknowledgeOverwrite: z.boolean(),
}).strict();

export function scriptReferences(workspace: unknown): Reference[] {
  const pending: unknown[] = [workspace];
  const references: Reference[] = [];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) { pending.push(...value); continue; }
    const block = value as Record<string, unknown>;
    const kind = block.type === 'download_library_file' ? 'library' : block.type === 'download_server_config' ? 'config' : null;
    if (kind) {
      const fields = block.fields && typeof block.fields === 'object' ? block.fields as Record<string, unknown> : {};
      references.push({ blockId: typeof block.id === 'string' && block.id ? block.id : null, kind, value: fields[kind === 'library' ? 'LIBRARY_FILE_ID' : 'CONFIG_NAME'] ?? null });
    }
    pending.push(...Object.values(block));
  }
  return references;
}

function readTarget(id: number) {
  const row = db.select().from(servers).where(eq(servers.id, id)).get();
  if (!row) throw new NotFoundError('Server not found');
  const configs = db.select({ id: serverConfigs.id, name: serverConfigs.name, url: serverConfigs.url })
    .from(serverConfigs).where(eq(serverConfigs.serverId, id)).orderBy(serverConfigs.id).all();
  const files = db.select({ id: libraryFiles.id, name: libraryFiles.name, originalFilename: libraryFiles.originalFilename })
    .from(serverLibraryFiles).innerJoin(libraryFiles, eq(serverLibraryFiles.libraryFileId, libraryFiles.id))
    .where(eq(serverLibraryFiles.serverId, id)).orderBy(libraryFiles.id).all();
  const reviews = db.select().from(serverScriptReviews).where(eq(serverScriptReviews.serverId, id)).all();
  const context: Context = { serverConfigs: configs, serverConfigFields: row.serverConfigFields ?? [], serverLibraryFiles: files };
  return { row, configs, files, reviews, context };
}

function state(target: ReturnType<typeof readTarget>, operation: Operation) {
  const workspace = target.row[`${operation}Blockly`];
  const script = target.row[operation];
  const revision = createHash('sha256').update(JSON.stringify({ operation, script, workspace, context: target.context })).digest('hex');
  return { script, workspace, revision };
}

export function recordImportedScriptReview(transaction: Parameters<Parameters<typeof db.transaction>[0]>[0], serverId: number, operation: Operation, needsReview: boolean) {
  const reviewedRevision = needsReview ? null : state(readTarget(serverId), operation).revision;
  transaction.insert(serverScriptReviews).values({ serverId, operation, needsReview, reviewedRevision })
    .onConflictDoUpdate({ target: [serverScriptReviews.serverId, serverScriptReviews.operation], set: { needsReview, reviewedRevision } }).run();
}

function generated(workspace: Record<string, unknown> | null, context: Context, operation: Operation): string | null {
  if (!workspace) return null;
  try { return generateHeadlessCode(workspace, context, operation); } catch { return null; }
}

export function mapScriptReferences(workspace: Record<string, unknown>, mappings: { blockId: string; value: string }[], context: Context) {
  const result = structuredClone(workspace);
  const references = scriptReferences(result);
  const ids = references.map(reference => reference.blockId);
  if (ids.some(id => !id) || new Set(ids).size !== ids.length || mappings.length !== references.length || new Set(mappings.map(mapping => mapping.blockId)).size !== mappings.length) {
    throw new BadRequestError('Every reference must have a unique block ID and an explicit mapping');
  }
  const selections = new Map(mappings.map(mapping => [mapping.blockId, mapping.value]));
  for (const reference of references) {
    const value = selections.get(reference.blockId!);
    if (!value) throw new BadRequestError('Every reference requires an explicit mapping');
    if (reference.kind === 'library') {
      if (!context.serverLibraryFiles?.some(file => String(file.id) === value)) throw new BadRequestError('Selected library file is not attached');
    } else if (context.serverConfigs?.filter(config => config.name === value).length !== 1) {
      throw new BadRequestError('Selected config name must be unique');
    }
  }
  const pending: unknown[] = [result];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) { pending.push(...value); continue; }
    const block = value as Record<string, unknown>;
    if ((block.type === 'download_library_file' || block.type === 'download_server_config') && typeof block.id === 'string') {
      if (!block.fields || typeof block.fields !== 'object' || Array.isArray(block.fields)) block.fields = {};
      (block.fields as Record<string, unknown>)[block.type === 'download_library_file' ? 'LIBRARY_FILE_ID' : 'CONFIG_NAME'] = selections.get(block.id);
    }
    pending.push(...Object.values(block));
  }
  return result;
}

export async function getScriptReview(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'private, no-store');
  const target = readTarget(parseServerId(String(req.params.id)));
  return {
    sourceRepoId: target.row.sourceRepoId,
    files: target.files,
    configs: target.configs,
    operations: scriptReviewOperations.map(operation => {
      const current = state(target, operation);
      const references = scriptReferences(current.workspace);
      const review = target.reviews.find(item => item.operation === operation);
      const baseline = generated(current.workspace, target.context, operation);
      return { operation, ...current, references, needsReview: review?.needsReview === true || (references.length > 0 && review?.reviewedRevision !== current.revision), generatedScript: baseline, overwriteRequired: current.script !== null && baseline !== current.script };
    }),
  };
}

export async function repairScriptReview(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'private, no-store');
  const id = parseServerId(String(req.params.id));
  const input = req.body as z.infer<typeof repairScriptSchema>;
  const updated = db.transaction(transaction => {
    const target = readTarget(id);
    const current = state(target, input.operation);
    if (current.revision !== input.revision) throw new ConflictError('Script or file context changed; refresh the review');
    if (!current.workspace) throw new BadRequestError('No workspace is available to repair');
    const baseline = generated(current.workspace, target.context, input.operation);
    if (current.script !== null && current.script !== baseline && !input.acknowledgeOverwrite) throw new ConflictError('Acknowledge replacing the saved JavaScript before repair');
    const workspace = mapScriptReferences(current.workspace, input.mappings, target.context);
    let script: string;
    try { script = generateHeadlessCode(workspace, target.context, input.operation); }
    catch { throw new BadRequestError('Workspace cannot be generated; saved script was not changed'); }
    if (script.length > 100_000) throw new BadRequestError('Generated script exceeds 100000 characters');
    const row = transaction.update(servers).set({ [input.operation]: script, [`${input.operation}Blockly`]: workspace }).where(eq(servers.id, id)).returning().get();
    if (!row) throw new NotFoundError('Server not found');
    const revision = state({ ...target, row }, input.operation).revision;
    transaction.insert(serverScriptReviews).values({ serverId: id, operation: input.operation, needsReview: false, reviewedRevision: revision })
      .onConflictDoUpdate({ target: [serverScriptReviews.serverId, serverScriptReviews.operation], set: { needsReview: false, reviewedRevision: revision } }).run();
    return row;
  });
  broadcast({ type: 'server:updated', payload: ServerResource.make(updated) as never });
  return { operation: input.operation, script: updated[input.operation], workspace: updated[`${input.operation}Blockly`] };
}