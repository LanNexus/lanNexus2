import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createError, defineEventHandler, getHeader, readRawBody, sendNoContent } from 'h3';
import { catalogSchema, eventGameIndexes, MAX_CATALOG_BYTES, MAX_METADATA_BYTES, requireCatalogAccess, validateArtwork } from '../../utils/catalog';

let uploading = false;

export default defineEventHandler(async (event) => {
  const filename = requireCatalogAccess(event);
  const contentType = getHeader(event, 'content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw createError({ statusCode: 415, statusMessage: 'Expected application/json' });
  }
  const length = getHeader(event, 'content-length');
  if (!length || !/^\d+$/.test(length) || getHeader(event, 'transfer-encoding')) {
    throw createError({ statusCode: 411, statusMessage: 'Content-Length required' });
  }
  if (Number(length) > MAX_CATALOG_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'Cloud catalog upload exceeds 48 MiB' });
  }
  if (uploading) throw createError({ statusCode: 409, statusMessage: 'A Cloud catalog upload is already in progress' });

  uploading = true;
  try {
    const body = await readRawBody(event, false);
    if (!body || body.length !== Number(length)) {
      throw createError({ statusCode: 400, statusMessage: 'Incomplete Cloud catalog' });
    }

    let input: unknown;
    try {
      input = JSON.parse(body.toString('utf8'));
    } catch {
      throw createError({ statusCode: 400, statusMessage: 'Invalid JSON' });
    }
    const parsed = catalogSchema.safeParse(input);
    if (!parsed.success) {
      throw createError({ statusCode: 400, statusMessage: 'Invalid Cloud catalog' });
    }
    const { data } = parsed;
    if (data.version === 2) {
      const { artwork, ...metadata } = data;
      if (Buffer.byteLength(JSON.stringify(metadata)) > MAX_METADATA_BYTES) {
        throw createError({ statusCode: 413, statusMessage: 'Cloud catalog metadata exceeds 4 MiB' });
      }
      if (data.events.some(event => eventGameIndexes(event).some(index => !event.startDate || index >= data.games.length))) {
        throw createError({ statusCode: 400, statusMessage: 'Invalid Cloud event game reference' });
      }
      if (data.activities.some(activity => activity.eventIndex !== undefined && activity.eventIndex >= data.events.length)) {
        throw createError({ statusCode: 400, statusMessage: 'Invalid Cloud activity event reference' });
      }
      if (data.activities.some(activity => activity.gameIndex !== undefined && activity.gameIndex >= data.games.length)) {
        throw createError({ statusCode: 400, statusMessage: 'Invalid Cloud activity game reference' });
      }
      if (!validateArtwork(data)) {
        throw createError({ statusCode: 400, statusMessage: 'Invalid Cloud catalog artwork' });
      }
    } else if (body.length > MAX_METADATA_BYTES) {
      throw createError({ statusCode: 413, statusMessage: 'Cloud catalog metadata exceeds 4 MiB' });
    }

    await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      await rename(temporary, filename);
    } finally {
      await rm(temporary, { force: true });
    }
    return sendNoContent(event);
  } finally {
    uploading = false;
  }
});
