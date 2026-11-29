import type Redis from 'ioredis';
import type { RateLimiter, RateLimitResult } from '@promptshield/core';

/**
 * Redis token-bucket rate limiter. The refill+consume is a single atomic Lua script so
 * concurrent gateway replicas can't over- or under-count (docs/16-edge-cases.md §ratelimit).
 */
const SCRIPT = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local refill = limit / (window * 1000)
local data = redis.call('HMGET', key, 'tokens', 'updated')
local tokens = tonumber(data[1])
local updated = tonumber(data[2])
if tokens == nil then tokens = limit; updated = now end
tokens = math.min(limit, tokens + (now - updated) * refill)
local allowed = 0
if tokens >= 1 then tokens = tokens - 1; allowed = 1 end
redis.call('HSET', key, 'tokens', tokens, 'updated', now)
redis.call('PEXPIRE', key, math.ceil(window * 1000 * 2))
local reset = 0
if allowed == 0 then reset = math.ceil((1 - tokens) / refill / 1000) end
return { allowed, limit, math.floor(tokens), reset }
`;

export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly redis: Redis) {}

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const result = (await this.redis.eval(
      SCRIPT,
      1,
      `rl:${key}`,
      String(limit),
      String(windowSeconds),
      String(Date.now()),
    )) as [number, number, number, number];
    const [allowed, lim, remaining, resetSeconds] = result;
    return { allowed: allowed === 1, limit: lim, remaining, resetSeconds };
  }
}
