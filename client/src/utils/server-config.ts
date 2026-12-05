import type { ServerConfigField, ServerConfigOption, ServerConfigScalarType, ServerConfigValueType } from '../api/servers';

export const dropdownValueTypes = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Boolean' },
];

export const configTypeOptions = [
  ...dropdownValueTypes,
  { value: 'json', label: 'JSON (advanced)' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'library-file', label: 'File Library' },
];

export interface DropdownOptionDraft {
  name: string;
  type: ServerConfigScalarType;
  raw: string;
}

export const booleanOptions = [
  { value: '', label: 'Choose True or False' },
  { value: 'true', label: 'True' },
  { value: 'false', label: 'False' },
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

export function validateConfigFields(fields: Pick<ServerConfigField, 'key'>[]): Record<number, string> {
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
  if ((type === 'text' || type === 'library-file') && typeof value === 'string') return value;
  // Preserve mismatched saved values visibly instead of silently coercing them.
  return JSON.stringify(value, null, 2) ?? '';
}

export function parseConfigValue(type: ServerConfigValueType, raw: string, options?: ServerConfigOption[]): { value?: unknown; error?: string } {
  if (type === 'dropdown' || type === 'library-file') {
    const option = options?.find(({ value }) => type === 'library-file'
      ? typeof value === 'string' && value === raw
      : formatConfigValue('dropdown', value) === raw);
    return option ? { value: option.value } : { error: type === 'library-file' ? 'Choose an attached library file.' : 'Choose one of the listed options.' };
  }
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

export function parseDropdownOptions(drafts: DropdownOptionDraft[]): { options: ServerConfigOption[]; error?: string } {
  if (!drafts.length || drafts.length > 100) return { options: [], error: 'Add between 1 and 100 options.' };
  const options: ServerConfigOption[] = [];
  for (const [index, draft] of drafts.entries()) {
    const name = draft.name.trim();
    if (!name || name.length > 255) return { options: [], error: `Enter a name for option ${index + 1} (up to 255 characters).` };
    const { value, error } = parseConfigValue(draft.type, draft.raw);
    if (error || (typeof value === 'string' && value.length > 4096)) {
      return { options: [], error: `Option ${index + 1}: ${error ?? 'Values must be at most 4,096 characters.'}` };
    }
    if (options.some((option) => option.name === name || option.value === value)) {
      return { options: [], error: 'Option names and values must be unique.' };
    }
    options.push({ name, value: value as ServerConfigOption['value'] });
  }
  return { options };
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
