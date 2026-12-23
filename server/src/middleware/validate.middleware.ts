import { Request, Response, NextFunction } from 'express';
import { ZodSchema } from 'zod';
import { firstFieldProblem } from './error.middleware.js';

export function validate(schema: ZodSchema) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const flat = result.error.flatten();
      res.status(400).json({
        error: firstFieldProblem(flat.fieldErrors, flat.formErrors),
        details: flat.fieldErrors,
      });
      return;
    }
    req.body = result.data;
    next();
  };
}

export function validateQuery(schema: ZodSchema) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({
        error: 'Invalid query parameters',
        details: result.error.flatten().fieldErrors,
      });
      return;
    }
    req.query = result.data;
    next();
  };
}
