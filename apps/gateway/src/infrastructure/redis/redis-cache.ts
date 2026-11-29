import type Redis from 'ioredis';
import type { CacheStore, Logger } from '@promptshield/core';

/**
 * Redis-backed CacheStore (CACHE=redis). Best-effort: a Redis outage degrades to
 * cache-bypass (miss-through) rather than failing the request. See
 * docs/17-production-readiness.md §resilience.
 */
export class RedisCacheStore implements CacheStore {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  async get(key: string): Promise<string | null> {
    try {
      return await this.redis.get(key);
    } catch (err) {
      this.logger.warn({ err, key }, 'cache get failed; treating as miss');
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    try {
      if (ttlSeconds && ttlSeconds > 0) {
        await this.redis.set(key, value, 'EX', ttlSeconds);
      } else {
        await this.redis.set(key, value);
      }
    } catch (err) {
      this.logger.warn({ err, key }, 'cache set failed; skipping');
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (err) {
      this.logger.warn({ err, key }, 'cache delete failed');
    }
  }
}
