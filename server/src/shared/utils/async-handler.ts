import type { Request, Response, NextFunction, RequestHandler, RouterOptions } from 'express';
import { Router } from 'express';

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

/** Default status code per HTTP method when the handler just returns a value. */
const DEFAULT_STATUS: Record<string, number> = {
  get: 200,
  post: 201,
  put: 200,
  patch: 200,
  delete: 204,
};

/**
 * Wrap a single async handler so rejected promises are forwarded to Express's error middleware.
 * Use this for one-off handlers (e.g. middleware files).
 */
export function asyncHandler(fn: AsyncHandler): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

/**
 * Create a Router that auto-serializes handler return values as JSON.
 *
 * Terminal handlers (0–2 args) can simply `return` data — it's sent as JSON
 * with the method's default status code. Throw or reject to trigger error middleware.
 *
 * Handlers that call `res.json()` / `res.end()` themselves should return `undefined`
 * to avoid double responses.
 */
export function createAsyncRouter(options?: RouterOptions): import('express').Router {
  const router = Router(options);

  for (const method of ROUTE_METHODS) {
    const original = router[method].bind(router);
    router[method] = (path: any, ...handlers: any[]) => {
      return original(path, ...handlers.map((h) => wrapHandler(h, method)));
    };
  }

  return router;
}

const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'all'] as const;

function wrapHandler(handler: any, method: string): any {
  if (typeof handler !== 'function') return handler;
  // 3+ args means middleware (has next) — leave untouched.
  if (handler.length >= 3) return handler;

  // Terminal handler: auto-serialize the return value.
  return (req: Request, res: Response, next: NextFunction) => {
    // Handler may override this before returning.
    res.statusCode = DEFAULT_STATUS[method] ?? 200;

    const result = handler(req, res, next);
    if (result && typeof (result as any).catch === 'function') {
      return (result as Promise<any>)
        .catch(next)
        .then((value) => sendResponse(res, value))
        .catch(() => {
          // The error was already forwarded, or the response could not be
          // sent (e.g. the client disconnected). Never leave this unhandled.
        });
    }
    // Sync handler returning a plain value — send it now.
    sendResponse(res, result);
    return result;
  };
}

function sendResponse(res: Response, value: unknown): void {
  if (res.headersSent) return; // handler sent the response itself
  if (res.statusCode === 204) { res.end(); return; }
  if (value === undefined) return; // handler will send manually
  res.json(value);
}
