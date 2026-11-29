import { z } from 'zod';
import { ValidationError } from '@/shared/errors';

export const SERVER_CONFIG_MAX_DEPTH = 32;

const keySchema = z.string().max(255).refine((key) => key.trim().length > 0, 'Key must not be blank');
const dropdownOptionSchema = z.object({
  name: z.string().trim().min(1).max(255),
  value: z.union([
    z.string().max(4096).refine((value) => value.trim().length > 0, 'Value must not be blank'),
    z.number().finite(),
    z.boolean(),
  ]),
}).strict();

export const serverConfigFieldSchema = z.discriminatedUnion('type', [
  z.object({ key: keySchema, type: z.enum(['text', 'number', 'boolean', 'json']) }).strict(),
  z.object({
    key: keySchema,
    type: z.literal('dropdown'),
    options: z.array(dropdownOptionSchema).min(1).max(100).superRefine((options, ctx) => {
      const names = new Set<string>();
      const values = new Set<string | number | boolean>();
      options.forEach(({ name, value }, index) => {
        if (names.has(name)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'name'], message: 'Duplicate option name' });
        if (values.has(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'value'], message: 'Duplicate option value' });
        names.add(name);
        values.add(value);
      });
    }),
  }).strict(),
]);

export const serverConfigFieldsSchema = z.array(serverConfigFieldSchema).max(100)
  .superRefine((fields, ctx) => {
    const keys = new Set<string>();
    fields.forEach((field, index) => {
      if (keys.has(field.key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'key'], message: 'Duplicate config key' });
      }
      keys.add(field.key);
    });
  });

export type ServerConfigField = z.infer<typeof serverConfigFieldSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** JSON only: finite numbers, plain objects, and a bounded nesting depth. */
export function isServerConfigJson(value: unknown, depth = 0): boolean {
  if (depth > SERVER_CONFIG_MAX_DEPTH) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isServerConfigJson(item, depth + 1));
  return isRecord(value) && Object.values(value).every((item) => isServerConfigJson(item, depth + 1));
}

// Unlike z.record, Object.fromEntries retains own keys such as __proto__ safely.
export const serverConfigSchema = z.custom<Record<string, unknown>>(
  (value) => isRecord(value) && isServerConfigJson(value),
  { message: 'Server config must be a JSON object with finite numbers and bounded nesting' },
).transform((value) => Object.fromEntries(Object.entries(value)));

export function inferServerConfigFields(config: Record<string, unknown> | null | undefined): ServerConfigField[] {
  return Object.entries(config ?? {}).map(([key, value]) => ({
    key,
    type: typeof value === 'string' ? 'text'
      : typeof value === 'number' ? 'number'
        : typeof value === 'boolean' ? 'boolean' : 'json',
  }));
}

/** Null/absent definitions infer legacy fields; an explicit [] stays empty. */
export function resolveServerConfigFields(
  fields: ServerConfigField[] | null | undefined,
  config: Record<string, unknown> | null | undefined,
): ServerConfigField[] {
  return fields ?? inferServerConfigFields(config);
}

function structurallyEqual(left: unknown, right: unknown, depth = 0): boolean {
  if (left === right) return true;
  if (depth > SERVER_CONFIG_MAX_DEPTH) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => structurallyEqual(value, right[index], depth + 1));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) =>
    Object.hasOwn(right, key) && structurallyEqual(left[key], right[key], depth + 1));
}

/** Validate supplied, changed declared values only; never rewrite runtime config. */
export function validateServerConfigValues(
  config: Record<string, unknown> | null | undefined,
  fields: ServerConfigField[],
  previous?: Record<string, unknown> | null,
): void {
  if (config == null) return;
  for (const field of fields) {
    if (!Object.hasOwn(config, field.key)) continue;
    const value = config[field.key];
    if (previous != null && Object.hasOwn(previous, field.key)
      && structurallyEqual(value, previous[field.key])) continue;
    const valid = field.type === 'dropdown' ? field.options.some((option) => option.value === value)
      : field.type === 'text' ? typeof value === 'string'
      : field.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : field.type === 'boolean' ? typeof value === 'boolean' : isServerConfigJson(value);
    if (!valid) {
      throw new ValidationError('Invalid server config', {
        serverConfig: [field.type === 'dropdown'
          ? 'A changed dropdown value must match a configured option'
          : 'A changed declared config value does not match its field type'],
      });
    }
  }
}
