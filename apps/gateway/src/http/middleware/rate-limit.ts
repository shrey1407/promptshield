import type { NextFunction, Request, Response } from 'express';
import {
  type AuthPrincipal,
  type EventBus,
  type RateLimiter,
  makeEvent,
  RateLimitedError,
} from '@promptshield/core';
import {
  HEADER_RATELIMIT_LIMIT,
  HEADER_RATELIMIT_REMAINING,
  HEADER_RATELIMIT_RESET,
} from '@promptshield/shared';
import type { PolicyService } from '../../services/policy.service';

/**
 * Stage 4: resolve the effective policy, enforce the request-rate window (per API key),
 * set X-RateLimit-* headers, and reject with 429 when exceeded. Stashes the resolved policy
 * on res.locals so the controller/ChatService reuse it (no second resolve).
 */
export function rateLimit(limiter: RateLimiter, policies: PolicyService, events: EventBus) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const principal = res.locals.principal as AuthPrincipal;
      const policy = await policies.resolve(principal);
      res.locals.policy = policy;

      const limit = policy.rateLimit.requestsPerMin;
      const result = await limiter.consume(`key:${principal.apiKeyId}`, limit, 60);

      res.setHeader(HEADER_RATELIMIT_LIMIT, String(result.limit));
      res.setHeader(HEADER_RATELIMIT_REMAINING, String(Math.max(0, result.remaining)));
      res.setHeader(HEADER_RATELIMIT_RESET, String(result.resetSeconds));

      if (!result.allowed) {
        await events.publish(
          makeEvent(
            'ratelimit.exceeded',
            principal.organizationId,
            { apiKeyId: principal.apiKeyId, limit },
            Date.now(),
            res.locals.correlationId as string,
          ),
        );
        throw new RateLimitedError('rate limit exceeded', result.resetSeconds);
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
