import type { Context } from 'hono';
import { z } from 'zod';
import { parseBody } from '@/shared/validate';
import { NotFoundError } from '@/shared/errors';

const promotionSchema = z.object({ expectedLatestRevision: z.number().int().positive().safe() });

export async function parsePromotion(c: Context) {
  const body = await parseBody(c, promotionSchema);
  const id = c.req.param('id');
  const generation = c.req.param('generation');
  if (!id || !generation) throw new NotFoundError('Revision not found');
  const value = c.req.param('revision');
  return {
    id,
    generation,
    revision: value && /^[1-9]\d*$/.test(value) ? Number(value) : NaN,
    expectedLatestRevision: body.expectedLatestRevision,
  };
}