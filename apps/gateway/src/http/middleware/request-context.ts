import type { NextFunction, Request, Response } from 'express';
import type { Logger } from '@promptshield/core';
import { HEADER_CORRELATION_ID } from '@promptshield/shared';
import { correlationId as newCorrelationId } from '../../utils/id';

/**
 * Stage 1 of the pipeline: assign a correlation id, start the latency timer, and bind a
 * request-scoped child logger. Everything downstream reads from res.locals.
 */
export function requestContext(logger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const id = newCorrelationId();
    res.locals.correlationId = id;
    res.locals.receivedAt = Date.now();
    res.locals.log = logger.child({ correlationId: id });
    res.setHeader(HEADER_CORRELATION_ID, id);
    next();
  };
}
