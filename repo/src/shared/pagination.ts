export interface PageMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export function buildMeta(page: number, perPage: number, total: number): PageMeta {
  return {
    page,
    perPage,
    total,
    totalPages: Math.ceil(total / perPage),
  };
}

export const DEFAULT_PER_PAGE = 20;
export const MAX_PER_PAGE = 100;
