import type { CatalogSite } from '#shared/catalog';

export const useCatalogSite = () => useFetch<CatalogSite>('/api/catalog-site', { key: 'catalog-site' });
