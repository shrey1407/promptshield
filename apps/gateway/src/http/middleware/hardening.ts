import type { NextFunction, Request, Response } from 'express';
import { type AuthPrincipal, type RateLimiter, RateLimitedError } from '@promptshield/core';
import { HEADER_RATELIMIT_LIMIT, HEADER_RATELIMIT_REMAINING } from '@promptshield/shared';

/** Baseline security response headers (helmet-lite, no extra dependency). */
export function securityHeaders() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  };
}

/**
 * Brute-force guard for the public login route. Two token buckets must both allow the attempt:
 * one per client IP and one per target account (email), so neither a single host nor a
 * distributed guesser gets more than a handful of tries a minute. Runs before password hashing,
 * so a flood is rejected cheaply. Behind a reverse proxy, set Express `trust proxy` so `req.ip`
 * is the real client rather than the proxy.
 */
export function loginRateLimit(limiter: RateLimiter, perIpPerMin = 20, perAccountPerMin = 10) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as { email?: unknown } | undefined;
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const byIp = await limiter.consume(`login:ip:${req.ip ?? 'unknown'}`, perIpPerMin, 60);
      const byAccount = email
        ? await limiter.consume(`login:acct:${email}`, perAccountPerMin, 60)
        : byIp;
      if (!byIp.allowed || !byAccount.allowed) {
        throw new RateLimitedError(
          'too many login attempts — try again shortly',
          Math.max(byIp.resetSeconds, byAccount.resetSeconds),
        );
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Fixed per-key rate limit for the control plane (/api/*), separate from chat policy. */
export function apiRateLimit(limiter: RateLimiter, limitPerMin: number) {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const principal = res.locals.principal as AuthPrincipal;
      const result = await limiter.consume(`api:${principal.apiKeyId}`, limitPerMin, 60);
      res.setHeader(HEADER_RATELIMIT_LIMIT, String(result.limit));
      res.setHeader(HEADER_RATELIMIT_REMAINING, String(Math.max(0, result.remaining)));
      if (!result.allowed)
        throw new RateLimitedError('api rate limit exceeded', result.resetSeconds);
      next();
    } catch (err) {
      next(err);
    }
  };
}
