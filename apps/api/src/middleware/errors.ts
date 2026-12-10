import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { logger } from '../services/logger.js';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const notFound: RequestHandler = (_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'This endpoint does not exist.'));
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Please check the provided information.', details: err.flatten().fieldErrors } }); return;
  }
  if (err instanceof ApiError) { res.status(err.status).json({ success: false, error: { code: err.code, message: err.message } }); return; }
  logger.error({ requestId: req.id, errorName: err instanceof Error ? err.name : 'UnknownError' }, 'Unhandled request error');
  res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' } });
};
