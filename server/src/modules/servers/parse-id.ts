import { BadRequestError } from '../../shared/errors';

/** Parse and validate a numeric server id from a route param. */
export function parseServerId(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new BadRequestError('Invalid server id');
  const id = Number.parseInt(raw, 10);
  if (id <= 0) throw new BadRequestError('Invalid server id');
  return id;
}
