import { describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { InMemoryRateLimiter } from '../../infrastructure/ratelimit/in-memory-rate-limiter';
import { loginRateLimit } from './hardening';

/** Run the middleware once; resolves to the error passed to next() (undefined = allowed). */
function attempt(
  mw: ReturnType<typeof loginRateLimit>,
  ip: string,
  email: string,
): Promise<unknown> {
  const req = { ip, body: { email, password: 'guess' } } as unknown as Request;
  return new Promise((resolve) => void mw(req, {} as Response, (err?: unknown) => resolve(err)));
}

describe('loginRateLimit', () => {
  it('throttles repeated attempts against one account, even from many IPs', async () => {
    const mw = loginRateLimit(new InMemoryRateLimiter(), 100, 5);
    for (let i = 0; i < 5; i += 1) {
      expect(await attempt(mw, `10.0.0.${i}`, 'admin@example.com')).toBeUndefined();
    }
    const err = await attempt(mw, '10.0.0.99', 'ADMIN@example.com '); // normalised to the same account
    expect(err).toMatchObject({ httpStatus: 429 });
    expect((err as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
  });

  it('throttles one IP spraying many accounts', async () => {
    const mw = loginRateLimit(new InMemoryRateLimiter(), 3, 100);
    for (let i = 0; i < 3; i += 1)
      expect(await attempt(mw, '10.0.0.1', `user${i}@example.com`)).toBeUndefined();
    expect(await attempt(mw, '10.0.0.1', 'user9@example.com')).toMatchObject({ httpStatus: 429 });
    // A different client is unaffected.
    expect(await attempt(mw, '10.0.0.2', 'user9@example.com')).toBeUndefined();
  });
});
