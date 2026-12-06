import type { NextFunction, Request, Response } from 'express';
import type { AuthStrategy } from '@promptshield/core';
import { UnauthorizedError } from '@promptshield/core';

/**
 * Stage 2: resolve the caller's token to a tenant principal, or 401. The token is read from
 * `Authorization: Bearer <token>` or, failing that, `x-api-key: <token>` — the header Anthropic
 * SDKs send — so `Anthropic(base_url=…, api_key="psk_…")` works without changes.
 */
export function authenticate(auth: AuthStrategy) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractToken(req);
      if (!token) {
        throw new UnauthorizedError(
          'missing API key: send "Authorization: Bearer <key>" or "x-api-key: <key>"',
        );
      }

      const principal = await auth.authenticate(token);
      if (!principal) throw new UnauthorizedError('invalid or expired API key');

      res.locals.principal = principal;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Bearer token first; fall back to the `x-api-key` header (Anthropic SDK convention). */
export function extractToken(req: Pick<Request, 'header'>): string | null {
  const bearer = extractBearer(req.header('authorization'));
  if (bearer) return bearer;
  const apiKey = req.header('x-api-key')?.trim();
  return apiKey || null;
}

function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !value) return null;
  return value.trim();
}
