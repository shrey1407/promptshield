import type { CacheEntry, CacheEntryRepository } from '@promptshield/core';

/** In-memory cache-hit analytics. */
export class InMemoryCacheEntryRepository implements CacheEntryRepository {
  private readonly entries = new Map<string, CacheEntry>();

  async recordHit(p: {
    organizationId: string;
    projectId: string;
    keyHash: string;
    provider: string;
    model: string;
    tokensSaved: number;
    costSavedMicros: number;
    currency: string;
  }): Promise<void> {
    const now = new Date();
    const existing = this.entries.get(p.keyHash);
    if (existing) {
      existing.hitCount += 1;
      existing.tokensSaved += p.tokensSaved;
      existing.costSavedMicros += p.costSavedMicros;
      existing.lastHitAt = now;
      return;
    }
    this.entries.set(p.keyHash, {
      id: p.keyHash,
      organizationId: p.organizationId,
      projectId: p.projectId,
      keyHash: p.keyHash,
      provider: p.provider,
      model: p.model,
      hitCount: 1,
      tokensSaved: p.tokensSaved,
      costSavedMicros: p.costSavedMicros,
      currency: p.currency,
      createdAt: now,
      lastHitAt: now,
    });
  }

  all(): CacheEntry[] {
    return [...this.entries.values()];
  }
}
