import type Redis from 'ioredis';
import type { SpendStore } from '@promptshield/core';

/** In-memory spend counter (integer micro-units) with per-key expiry. */
export class InMemorySpendStore implements SpendStore {
  private readonly store = new Map<string, { value: number; expiresAt: number }>();

  async add(key: string, deltaMicros: number, ttlSeconds: number): Promise<number> {
    const now = Date.now();
    const existing = this.store.get(key);
    const value = (existing && existing.expiresAt > now ? existing.value : 0) + deltaMicros;
    this.store.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
    return value;
  }

  async get(key: string): Promise<number> {
    const existing = this.store.get(key);
    if (!existing || existing.expiresAt <= Date.now()) return 0;
    return existing.value;
  }
}

/** Redis spend counter — atomic INCRBY so concurrent replicas can't lose increments. */
export class RedisSpendStore implements SpendStore {
  constructor(private readonly redis: Redis) {}

  async add(key: string, deltaMicros: number, ttlSeconds: number): Promise<number> {
    const total = await this.redis.incrby(key, deltaMicros);
    await this.redis.expire(key, ttlSeconds);
    return total;
  }

  async get(key: string): Promise<number> {
    const v = await this.redis.get(key);
    return v ? Number(v) : 0;
  }
}
