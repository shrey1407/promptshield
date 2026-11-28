import type { RateLimiter, RateLimitResult } from '@promptshield/core';

interface Bucket {
  tokens: number;
  updated: number;
}

/** Token-bucket rate limiter (in-memory). Default backend + test fake. */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const now = Date.now();
    const refillPerMs = limit / (windowSeconds * 1000);
    const bucket = this.buckets.get(key) ?? { tokens: limit, updated: now };

    bucket.tokens = Math.min(limit, bucket.tokens + (now - bucket.updated) * refillPerMs);
    bucket.updated = now;

    let allowed = false;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      allowed = true;
    }
    this.buckets.set(key, bucket);

    const remaining = Math.floor(bucket.tokens);
    const resetSeconds = allowed ? 0 : Math.ceil((1 - bucket.tokens) / refillPerMs / 1000);
    return { allowed, limit, remaining, resetSeconds };
  }
}
