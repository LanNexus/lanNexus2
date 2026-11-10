import { AppError } from './base';

export class BadRequestError extends AppError {
  readonly statusCode = 400;
  readonly code: string = 'BAD_REQUEST';
  constructor(
    message = 'Bad request',
    public details?: unknown,
  ) {
    super(message);
  }
}

export class ValidationError extends BadRequestError {
  override readonly code = 'VALIDATION_ERROR';
  constructor(
    message = 'Validation failed',
    details?: unknown,
  ) {
    super(message, details);
  }
}

export class UnauthorizedError extends AppError {
  readonly statusCode = 401;
  readonly code = 'UNAUTHORIZED';
  constructor(message = 'Unauthorized') {
    super(message);
  }
}

export class ForbiddenError extends AppError {
  readonly statusCode = 403;
  readonly code = 'FORBIDDEN';
  constructor(message = 'Forbidden') {
    super(message);
  }
}

export class NotFoundError extends AppError {
  readonly statusCode = 404;
  readonly code = 'NOT_FOUND';
  constructor(message = 'Resource not found') {
    super(message);
  }
}

export class ConflictError extends AppError {
  readonly statusCode = 409;
  readonly code = 'CONFLICT';
  constructor(message = 'Resource already exists') {
    super(message);
  }
}

export class BadGatewayError extends AppError {
  readonly statusCode = 502;
  readonly code = 'BAD_GATEWAY';
  constructor(message = 'Upstream service unavailable') {
    super(message);
  }
}

export class ServiceUnavailableError extends AppError {
  readonly statusCode = 503;
  readonly code: string = 'SERVICE_UNAVAILABLE';
  constructor(message = 'Service unavailable') {
    super(message);
  }
}

export class InternalError extends AppError {
  readonly statusCode = 500;
  readonly code = 'INTERNAL_ERROR';
  constructor(message = 'Internal server error') {
    super(message);
  }
}
