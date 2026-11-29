import { createError, defineEventHandler, getRouterParam, send, setResponseHeader } from 'h3';
import { browseCatalogPath, imageIdSchema, imageMime, readCatalog } from '../../utils/catalog';

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const id = imageIdSchema.safeParse(getRouterParam(event, 'id'));
  const filename = browseCatalogPath(event);
  if (!id.success || !filename) {
    throw createError({ statusCode: 404, statusMessage: 'Catalog artwork not found' });
  }
  const catalog = await readCatalog(filename);
  const encoded = catalog?.version === 2 ? catalog.artwork[id.data] : undefined;
  if (!encoded) throw createError({ statusCode: 404, statusMessage: 'Catalog artwork not found' });

  const bytes = Buffer.from(encoded, 'base64');
  const mime = imageMime(bytes);
  if (!mime) throw createError({ statusCode: 404, statusMessage: 'Catalog artwork not found' });

  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff');
  return send(event, bytes, mime);
});
