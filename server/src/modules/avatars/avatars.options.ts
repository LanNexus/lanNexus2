import { BadRequestError } from '../../shared/errors';

/**
 * Keys that DiceBear expects as scalars (not arrays).
 * Everything else gets wrapped in a single-element array.
 */
const SCALAR_KEYS = new Set([
  'seed',
  'size',
  'radius',
  'scale',
  'translateX',
  'translateY',
  'rotate',
  'flip',
  'topProbability',
  'accessoriesProbability',
  'facialHairProbability',
  'shirtGraphic',
  'clip',
  'randomizeIds',
]);

/**
 * Decode the base64url-encoded `q` query parameter into a options object.
 *
 * The client encodes options as:
 *   btoa(JSON.stringify(options)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
 */
export function parseQParameter(rawQ: unknown): Record<string, unknown> {
  if (typeof rawQ !== 'string' || rawQ.trim() === '') {
    throw new BadRequestError('Missing required "q" parameter');
  }

  // base64url → base64
  let b64 = rawQ.replace(/-/g, '+').replace(/_/g, '/');

  // Restore padding
  const padding = 4 - (b64.length % 4);
  if (padding !== 4) b64 = b64 + '='.repeat(padding);

  let jsonString: string;
  try {
    jsonString = Buffer.from(b64, 'base64').toString('utf8');
  } catch {
    throw new BadRequestError('Invalid base64 encoding in "q" parameter');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    throw new BadRequestError('Invalid JSON in "q" parameter');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BadRequestError('"q" parameter must be a JSON object');
  }

  return parsed as Record<string, unknown>;
}

/**
 * Normalize options so that DiceBear receives arrays for all choice fields.
 * Scalar keys are preserved as-is. Null/undefined values are stripped.
 * Explicit feature choices are always visible unless a probability is supplied.
 */
export function normalizeOptions(input: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (value === null || value === undefined) continue;

    if (SCALAR_KEYS.has(key)) {
      // Preserve scalar as-is
      result[key] = value;
    } else if (typeof value === 'object' && !Array.isArray(value)) {
      // Nested object (e.g., mouth: { ... }) — preserve as-is
      result[key] = value;
    } else if (Array.isArray(value)) {
      // Already an array
      result[key] = value;
    } else {
      // Wrap scalar in single-element array
      result[key] = [value];
    }
  }

  for (const feature of ['accessories', 'facialHair', 'top'] as const) {
    const probability = `${feature}Probability`;
    if (!Object.hasOwn(input, feature) || result[probability] !== undefined) continue;
    const value = input[feature];
    if (value === undefined) continue;
    const choices = Array.isArray(value) ? value : [value];
    result[probability] = choices.some((choice) =>
      typeof choice === 'string' && choice.length > 0 && choice !== 'blank' && choice !== 'noHair'
    ) ? 100 : 0;
  }

  return result;
}

/** Strip the custom `shirtGraphic` key before passing to DiceBear. */
export function stripCustomKeys(options: Record<string, unknown>): Record<string, unknown> {
  const { shirtGraphic: _, ...rest } = options;
  return rest;
}
