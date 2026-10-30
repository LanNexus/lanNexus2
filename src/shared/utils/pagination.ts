export interface PaginationOptions {
  page?: number;
  perPage?: number;
}

export const DEFAULT_PAGE = 1;
export const DEFAULT_PER_PAGE = 20;
export const MAX_PER_PAGE = 100;

export function parsePagination(query: PaginationOptions) {
  const page = Math.max(1, query.page ?? DEFAULT_PAGE);
  const perPage = Math.min(MAX_PER_PAGE, Math.max(1, query.perPage ?? DEFAULT_PER_PAGE));
  return { page, perPage, offset: (page - 1) * perPage };
}

export function buildMeta(total: number, page: number, perPage: number) {
  return { page, perPage, total, totalPages: Math.ceil(total / perPage) };
}
