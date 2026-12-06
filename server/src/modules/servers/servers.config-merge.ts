import { ValidationError } from '@/shared/errors';
import {
  resolveServerConfigFields, serverConfigFieldsSchema, validateServerConfigValues,
} from './servers.config';
import type { ServerConfigField } from './servers.config';

export interface ServerConfigMergeInput {
  fields: ServerConfigField[] | null | undefined;
  values: Record<string, unknown> | null | undefined;
}

export type ServerConfigMergeConflict =
  | { key: string; kind: 'definition'; local: ServerConfigField; incoming: ServerConfigField }
  | { key: string; kind: 'invalid-definition'; messages: string[] }
  | { key: string; kind: 'invalid-value'; source: 'local' | 'incoming' };

export interface ServerConfigMergeResult {
  fields: ServerConfigField[];
  values: Record<string, unknown>;
  conflicts: ServerConfigMergeConflict[];
  addedFieldKeys: string[];
  missingValueKeys: string[];
  libraryFileResolutions: { key: string; source: 'local' | 'incoming' }[];
}

function definitionsEqual(left: ServerConfigField, right: ServerConfigField): boolean {
  if (left.key !== right.key || left.type !== right.type) return false;
  if (left.type !== 'dropdown' || right.type !== 'dropdown') return true;
  return left.options.length === right.options.length && left.options.every((option, index) => {
    const other = right.options[index];
    return other !== undefined && option.name === other.name && option.value === other.value;
  });
}

export function mergeServerConfig(local: ServerConfigMergeInput, incoming: ServerConfigMergeInput): ServerConfigMergeResult {
  const fields = structuredClone(resolveServerConfigFields(local.fields, local.values));
  const values = structuredClone(Object.fromEntries(Object.entries(local.values ?? {})));
  const localFields = new Map(fields.map((field) => [field.key, field]));
  const incomingKeys = new Set<string>();
  const conflicts: ServerConfigMergeConflict[] = [];
  const addedFieldKeys: string[] = [];
  const libraryFileResolutions: ServerConfigMergeResult['libraryFileResolutions'] = [];
  for (const field of fields) {
    if (field.type === 'library-file' && Object.hasOwn(values, field.key)) {
      libraryFileResolutions.push({ key: field.key, source: 'local' });
    }
  }

  for (const candidate of resolveServerConfigFields(incoming.fields, incoming.values)) {
    const parsed = serverConfigFieldsSchema.safeParse([candidate]);
    if (!parsed.success) {
      conflicts.push({ key: candidate.key, kind: 'invalid-definition', messages: parsed.error.issues.map((issue) => issue.message) });
      continue;
    }
    const field = parsed.data[0]!;
    if (incomingKeys.has(field.key)) {
      conflicts.push({ key: field.key, kind: 'invalid-definition', messages: ['Duplicate incoming config key'] });
      continue;
    }
    incomingKeys.add(field.key);
    const localField = localFields.get(field.key);
    if (localField) {
      if (!definitionsEqual(localField, field)) {
        conflicts.push({ key: field.key, kind: 'definition', local: structuredClone(localField), incoming: structuredClone(field) });
      }
      continue;
    }
    if (fields.length >= 100) {
      conflicts.push({ key: field.key, kind: 'invalid-definition', messages: ['Maximum of 100 config fields exceeded'] });
      continue;
    }

    fields.push(structuredClone(field));
    addedFieldKeys.push(field.key);
    const source = Object.hasOwn(values, field.key) ? 'local'
      : Object.hasOwn(incoming.values ?? {}, field.key) ? 'incoming' : undefined;
    if (source === undefined) continue;
    const value = source === 'local' ? values[field.key] : incoming.values![field.key];
    try {
      validateServerConfigValues(Object.fromEntries([[field.key, value]]), [field]);
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      conflicts.push({ key: field.key, kind: 'invalid-value', source });
      continue;
    }
    if (source === 'incoming') {
      Object.defineProperty(values, field.key, { value: structuredClone(value), enumerable: true, writable: true, configurable: true });
    }
    if (field.type === 'library-file') libraryFileResolutions.push({ key: field.key, source });
  }

  const missingValueKeys = fields.filter((field) => !Object.hasOwn(values, field.key)).map((field) => field.key);
  return { fields, values, conflicts, addedFieldKeys, missingValueKeys, libraryFileResolutions };
}