import { describe, expect, it } from 'vitest';
import { InMemoryRateLimiter } from './in-memory-rate-limiter';

describe('InMemoryRateLimiter (token bucket)', () => {
  it('allows up to the limit then rejects with a reset hint', async () => {
    const rl = new InMemoryRateLimiter();
    const limit = 3;
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(await rl.consume('key:test', limit, 60));
    }

    const allowed = results.filter((r) => r.allowed).length;
    expect(allowed).toBe(3);
    expect(results[4]!.allowed).toBe(false);
    expect(results[4]!.resetSeconds).toBeGreaterThan(0);
    expect(results[4]!.limit).toBe(limit);
  });

  it('keeps separate buckets per key', async () => {
    const rl = new InMemoryRateLimiter();
    const a = await rl.consume('key:a', 1, 60);
    const b = await rl.consume('key:b', 1, 60);
    expect(a.allowed).toBe(true);
    expect(b.allowed).toBe(true);
  });
});
