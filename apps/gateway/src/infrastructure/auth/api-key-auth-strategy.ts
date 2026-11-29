/**
 * API-key auth strategy. Resolves a bearer token to a tenant principal.
 * Lookups are Redis/memory-cached with a short TTL; revocation is caught within the TTL
 * window (explicit invalidation on key change arrives in Phase 1). Expiry and status are
 * re-checked on every call. See docs/16-edge-cases.md §auth.
 */
import {
  type ApiKey,
  type ApiKeyRepository,
  type AuthPrincipal,
  type AuthStrategy,
  type CacheStore,
  type Clock,
  systemClock,
} from '@promptshield/core';
import { sha256 } from '../../utils/id';

const AUTH_CACHE_TTL_SECONDS = 30;

export class ApiKeyAuthStrategy implements AuthStrategy {
  constructor(
    private readonly apiKeys: ApiKeyRepository,
    private readonly cache: CacheStore,
    private readonly clock: Clock = systemClock,
  ) {}

  async authenticate(token: string): Promise<AuthPrincipal | null> {
    if (!token) return null;
    const hash = sha256(token);
    const apiKey = await this.resolve(hash);
    if (!apiKey) return null;
    if (apiKey.status !== 'active') return null;
    if (apiKey.expiresAt && new Date(apiKey.expiresAt) < this.clock.now()) return null;

    return {
      organizationId: apiKey.organizationId,
      projectId: apiKey.projectId,
      apiKeyId: apiKey.id,
      userId: apiKey.userId,
      role: apiKey.role ?? 'member',
      scopes: apiKey.scopes,
      allowedProviders: apiKey.allowedProviders,
    };
  }

  private async resolve(hash: string): Promise<ApiKey | null> {
    const cacheKey = `auth:key:${hash}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) return JSON.parse(cached) as ApiKey;

    const apiKey = await this.apiKeys.findByHash(hash);
    if (apiKey) {
      await this.cache.set(cacheKey, JSON.stringify(apiKey), AUTH_CACHE_TTL_SECONDS);
    }
    return apiKey;
  }
}
