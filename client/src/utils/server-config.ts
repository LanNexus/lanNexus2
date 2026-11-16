import type { ServerConfigField, ServerConfigValueType } from '../api/servers';

export const configTypeOptions = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'json', label: 'JSON (advanced)' },
];

export function inferConfigFields(config: Record<string, unknown> | null): ServerConfigField[] {
  return Object.entries(config ?? {}).map(([key, value]) => ({
    key,
    type: typeof value === 'string' ? 'text' : typeof value === 'number' ? 'number'
      : typeof value === 'boolean' ? 'boolean' : 'json',
  }));
}

export function resolveConfigFields(fields: ServerConfigField[] | null | undefined, config: Record<string, unknown> | null) {
  return fields ?? inferConfigFields(config);
}

export function validateConfigFields(fields: ServerConfigField[]): Record<number, string> {
  const errors: Record<number, string> = {};
  const keys = new Set<string>();
  fields.forEach((field, index) => {
    if (!field.key.trim()) errors[index] = 'Enter a field name.';
    else if (keys.has(field.key)) errors[index] = 'This field name is already used.';
    keys.add(field.key);
  });
  return errors;
}

export function formatConfigValue(type: ServerConfigValueType, value: unknown): string {
  if (type === 'text' && typeof value === 'string') return value;
  // Preserve mismatched saved values visibly instead of silently coercing them.
  return JSON.stringify(value, null, 2) ?? '';
}

export function parseConfigValue(type: ServerConfigValueType, raw: string): { value?: unknown; error?: string } {
  if (type === 'text') return raw.trim() ? { value: raw } : { error: 'Enter a value.' };
  if (type === 'boolean') {
    return raw === 'true' || raw === 'false' ? { value: raw === 'true' } : { error: 'Choose True or False.' };
  }
  if (type === 'number') {
    const text = raw.trim();
    return /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text) && Number.isFinite(Number(text))
      ? { value: Number(text) } : { error: 'Enter a finite JSON number (for example, 24 or 1.5).' };
  }
  try {
    const value: unknown = JSON.parse(raw);
    // Iterative traversal bounds nesting without risking recursive stack overflow.
    // The enclosing serverConfig object occupies depth zero on the API.
    const pending = [{ value, depth: 1 }];
    while (pending.length) {
      const item = pending.pop()!;
      if (item.depth > 32) return { error: 'JSON may be nested at most 32 levels including the configuration object.' };
      if (typeof item.value === 'number' && !Number.isFinite(item.value)) return { error: 'JSON numbers must be finite.' };
      if (item.value !== null && typeof item.value === 'object') {
        for (const child of Object.values(item.value)) pending.push({ value: child, depth: item.depth + 1 });
      }
    }
    return { value };
  } catch {
    return { error: 'Enter valid JSON, such as an object, array, or null.' };
  }
}

// Stable content comparison ignores object key ordering and unrelated status updates.
export function configFingerprint(value: unknown): string {
  function canonical(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(canonical);
    if (item !== null && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)]));
    }
    return item;
  }
  return JSON.stringify(canonical(value));
}
