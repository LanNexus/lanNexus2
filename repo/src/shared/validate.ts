import type { Context } from 'hono';
import { z } from 'zod';
import { ValidationError } from './errors';

/**
 * Parse and validate query parameters with a Zod schema. Throws a
 * ValidationError (400) with field-level details on failure.
 */
export function parseQuery<T extends z.ZodTypeAny>(c: Context, schema: T): z.infer<T> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) {
    throw new ValidationError('Invalid query parameters', parsed.error.flatten());
  }
  return parsed.data;
}

/**
 * Parse and validate a JSON request body with a Zod schema. Throws a
 * ValidationError (400) with field-level details on failure.
 */
export async function parseBody<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
): Promise<z.infer<T>> {
  let data: unknown;
  try {
    data = await c.req.json();
  } catch {
    throw new ValidationError('Invalid JSON body');
  }

  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid request body', parsed.error.flatten());
  }
  return parsed.data;
}
