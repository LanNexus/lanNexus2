import { z } from 'zod';
import { generateHeadlessCode } from '@/modules/mcp/blockly-compiler';

const libraryReference = z.object({ sourceId: z.number().int().positive().safe(), entry: z.string().max(255) }).strict();
const configReference = z.object({ name: z.string().min(1).max(255), sourceUrl: z.string().min(1).max(8192), entry: z.string().max(255) }).strict();
const serverConfigLibraryReference = z.object({
  key: z.string().min(1).max(255),
  sourceId: z.number().int().positive().safe(),
  sourceUrl: z.string().min(1).max(8192),
  entry: z.string().max(255),
}).strict();

export const fileReferencesSchema = z.object({
  version: z.literal(1),
  libraryFiles: z.array(libraryReference).max(256),
  configs: z.array(configReference).max(1000),
  serverConfigLibraryFiles: z.array(serverConfigLibraryReference).max(100).optional(),
}).strict().superRefine((references, context) => {
  for (const values of [references.libraryFiles.map(item => item.sourceId), references.libraryFiles.map(item => item.entry), references.configs.map(item => item.entry), references.configs.map(item => item.sourceUrl)]) {
    if (new Set<string | number>(values).size !== values.length) context.addIssue({ code: 'custom', message: 'Duplicate file reference' });
  }
  const keys = references.serverConfigLibraryFiles?.map(item => item.key) ?? [];
  if (new Set(keys).size !== keys.length) context.addIssue({ code: 'custom', message: 'Duplicate server config file reference' });
});

export type FileReferences = z.infer<typeof fileReferencesSchema>;
type Context = NonNullable<Parameters<typeof generateHeadlessCode>[1]>;
type Operation = 'install' | 'uninstall' | 'play' | 'stop' | 'query';

export function remapBlocklyReferences(
  operation: Operation,
  script: string | null,
  workspace: Record<string, unknown> | null,
  sourceContext: Context,
  destinationContext: Context,
  libraryIds: Map<string, string>,
): { script: string | null; workspace: Record<string, unknown> | null; review: boolean } {
  if (!workspace) return { script, workspace, review: /\bdownload(?:LibraryFile|ServerConfig)\s*\(/.test(script ?? '') };
  const updated = structuredClone(workspace);
  const pending: unknown[] = [updated];
  let referenced = false;
  let unresolved = false;
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) { pending.push(...value); continue; }
    const block = value as Record<string, unknown>;
    const fields = block.fields as Record<string, unknown> | undefined;
    if (block.type === 'download_library_file') {
      referenced = true;
      const sourceId = fields?.LIBRARY_FILE_ID;
      const destinationId = typeof sourceId === 'string' ? libraryIds.get(sourceId) : undefined;
      if (!fields || !destinationId) unresolved = true;
      else fields.LIBRARY_FILE_ID = destinationId;
    } else if (block.type === 'download_server_config') {
      referenced = true;
      const name = fields?.CONFIG_NAME;
      const oldMatches = sourceContext.serverConfigs?.filter(config => config.name === name) ?? [];
      const newMatches = destinationContext.serverConfigs?.filter(config => config.name === name) ?? [];
      if (oldMatches.length !== 1 || newMatches.length !== 1) unresolved = true;
    }
    pending.push(...Object.values(block));
  }
  if (!referenced) return { script, workspace, review: /\bdownload(?:LibraryFile|ServerConfig)\s*\(/.test(script ?? '') };
  if (unresolved || script === null) return { script, workspace, review: true };
  try {
    if (generateHeadlessCode(workspace, sourceContext, operation) !== script) return { script, workspace, review: true };
    const generated = generateHeadlessCode(updated, destinationContext, operation);
    if (generated.length > 100_000) return { script, workspace, review: true };
    return { script: generated, workspace: updated, review: false };
  } catch {
    return { script, workspace, review: true };
  }
}