import type { NextFunction, Request, Response } from 'express';
import { type Logger, isDomainError, RateLimitedError } from '@promptshield/core';

interface ErrorBody {
  status: number;
  type: string;
  code: string;
  message: string;
}

/**
 * express.json() rejections (malformed JSON, oversize body, …) are client errors. Answer with a
 * clean message rather than the parser's text, which echoes fragments of the body back.
 */
function bodyParserError(err: unknown): ErrorBody | null {
  const e = err as { type?: unknown; status?: unknown; expose?: unknown; limit?: unknown } | null;
  if (typeof e?.type !== 'string') return null;
  if (e.type === 'entity.parse.failed') {
    return {
      status: 400,
      type: 'invalid_request',
      code: 'INVALID_REQUEST',
      message: 'request body is not valid JSON',
    };
  }
  if (e.type === 'entity.too.large') {
    const limit = typeof e.limit === 'number' ? ` (limit ${e.limit} bytes)` : '';
    return {
      status: 413,
      type: 'payload_too_large',
      code: 'PAYLOAD_TOO_LARGE',
      message: `request body is too large${limit}`,
    };
  }
  // Any other http-errors client error from the parser (unsupported charset, aborted upload, …).
  if (e.expose === true && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
    return {
      status: e.status,
      type: 'invalid_request',
      code: 'INVALID_REQUEST',
      message: 'request body could not be read',
    };
  }
  return null;
}

/** Outermost wrapper: turn any thrown error into the standard envelope + correct status. */
export function errorHandler(logger: Logger) {
  // Express recognises an error handler by its 4 parameters, so `_next` must stay.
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

    const bodyError = bodyParserError(err);
    if (bodyError) {
      const { status, ...error } = bodyError;
      res.status(status).json({ error: { ...error, correlationId } });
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
      error: {
        type: 'not_found',
        message: 'route not found',
        code: 'NOT_FOUND',
        correlationId: res.locals.correlationId ?? null,
      },
    });
  };
}
