import { createError, defineEventHandler } from 'h3';
import { readCatalog, requireCatalogAccess } from '../../utils/catalog';

export default defineEventHandler(async (event) => {
  const catalog = await readCatalog(requireCatalogAccess(event));
  if (!catalog) {
    throw createError({ statusCode: 404, statusMessage: 'No Cloud catalog has been pushed' });
  }
  return catalog;
});
