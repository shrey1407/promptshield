import type { NextFunction, Request, Response } from 'express';
import { type Logger, isDomainError, RateLimitedError } from '@promptshield/core';

/** Outermost wrapper: turn any thrown error into the standard envelope + correct status. */
export function errorHandler(logger: Logger) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    const correlationId = (res.locals.correlationId as string) ?? null;

    if (isDomainError(err)) {
      if (err instanceof RateLimitedError && err.retryAfterSeconds) {
        res.setHeader('retry-after', String(err.retryAfterSeconds));
      }
      res.status(err.httpStatus).json({
        error: { type: err.type, message: err.message, code: err.code, correlationId },
      });
      return;
    }

    const message = err instanceof Error ? err.message : 'unexpected error';
    logger.error({ err, correlationId }, 'unhandled error');
    res.status(500).json({
      error: {
        type: 'internal_error',
        message,
        code: 'INTERNAL_ERROR',
        correlationId,
      },
    });
  };
}

export function notFoundHandler() {
  return (_req: Request, res: Response): void => {
    res.status(404).json({
      error: { type: 'not_found', message: 'route not found', code: 'NOT_FOUND', correlationId: res.locals.correlationId ?? null },
    });
  };
}
