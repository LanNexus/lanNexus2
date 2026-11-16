import type { Request, Response, NextFunction } from 'express';
import { env } from '../config';
import { AppError, BadRequestError } from '../shared/errors';

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  // Streaming exports cannot be replaced with JSON after bytes were sent.
  if (res.destroyed) return;
  if (res.headersSent) {
    _next(err);
    return;
  }
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      message: err.message,
      code: err.code,
      ...(err instanceof BadRequestError && err.details ? { details: err.details } : {}),
    });
    return;
  }

  console.error('Unexpected error:', err);
  res.status(500).json({
    message: env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
    code: 'INTERNAL_ERROR',
  });
}
