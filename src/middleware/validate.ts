import type { Request, Response, NextFunction } from 'express';
import { z, ZodError } from 'zod';
import { ValidationError } from '../shared/errors';

type SchemaTarget = 'body' | 'query' | 'params';

export function validate(schema: z.ZodSchema, target: SchemaTarget = 'body') {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      req[target] = schema.parse(req[target]);
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        next(new ValidationError('Request validation failed', err.flatten().fieldErrors));
      } else {
        next(err);
      }
    }
  };
}
