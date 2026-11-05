/**
 * Response format conventions:
 *
 * Success — return the payload directly (resource, array, or null).
 * The HTTP status code (2xx) signals success.
 *
 * Error — the global error handler returns a flat object:
 *   { message: string; code: string; details?: unknown }
 * The HTTP status code (4xx/5xx) signals failure.
 *
 * No `success` boolean. No `data` wrapper.
 */
export interface ErrorResponse {
  message: string;
  code: string;
  details?: unknown;
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}
