import type { Collection, Db } from 'mongodb';
import type { CacheEntryRepository } from '@promptshield/core';

/** Mongo-backed cache-hit analytics (upsert + $inc). */
export class MongoCacheEntryRepository implements CacheEntryRepository {
  private readonly collection: Collection;

  constructor(db: Db) {
    this.collection = db.collection('cacheEntries');
  }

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
    await this.collection.updateOne(
      { _id: p.keyHash as never },
      {
        $setOnInsert: {
          organizationId: p.organizationId,
          projectId: p.projectId,
          provider: p.provider,
          model: p.model,
          currency: p.currency,
          createdAt: now,
        },
        $inc: { hitCount: 1, tokensSaved: p.tokensSaved, costSavedMicros: p.costSavedMicros },
        $set: { lastHitAt: now },
      },
      { upsert: true },
    );
  }
}
