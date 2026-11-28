import type { Collection, Db } from 'mongodb';
import type { CostRollup, RollupDelta, RollupQuery, RollupRepository } from '@promptshield/core';

/** Mongo-backed rollups (materialized views) + processed-event guard with TTL. */
export class MongoRollupRepository implements RollupRepository {
  private readonly rollups: Collection;
  private readonly processed: Collection;

  constructor(db: Db) {
    this.rollups = db.collection('costRollups');
    this.processed = db.collection('processedEvents');
  }

  async ensureIndexes(): Promise<void> {
    await this.rollups.createIndex({ organizationId: 1, dimension: 1, period: -1 } as never);
    // Bound the idempotency guard: drop markers after 2 days.
    await this.processed.createIndex({ at: 1 } as never, { expireAfterSeconds: 172_800 });
  }

  private keyOf(d: RollupDelta): string {
    return `${d.dimension}:${d.period}:${d.provider}:${d.projectId}:${d.userId}:${d.model}`;
  }

  async increment(d: RollupDelta): Promise<void> {
    const now = new Date();
    await this.rollups.updateOne(
      { _id: this.keyOf(d) as never },
      {
        $setOnInsert: {
          organizationId: d.organizationId,
          dimension: d.dimension,
          period: d.period,
          provider: d.provider,
          projectId: d.projectId,
          userId: d.userId,
          model: d.model,
          currency: d.currency,
        },
        $inc: {
          requests: d.requests,
          cacheHits: d.cacheHits,
          errorCount: d.errorCount,
          promptTokens: d.promptTokens,
          completionTokens: d.completionTokens,
          costMicros: d.costMicros,
          latencySumMs: d.latencyMs,
        },
        $max: { latencyMaxMs: d.latencyMs },
        $set: { updatedAt: now },
      },
      { upsert: true },
    );
  }

  async query(q: RollupQuery): Promise<CostRollup[]> {
    const filter: Record<string, unknown> = {
      organizationId: q.organizationId,
      dimension: q.dimension,
    };
    if (q.from || q.to) {
      const range: Record<string, string> = {};
      if (q.from) range.$gte = q.from;
      if (q.to) range.$lte = q.to;
      filter.period = range;
    }
    if (q.provider) filter.provider = q.provider;
    if (q.projectId) filter.projectId = q.projectId;
    if (q.userId) filter.userId = q.userId;
    if (q.model) filter.model = q.model;

    const docs = await this.rollups.find(filter).toArray();
    return docs.map((d) => {
      const { _id, ...rest } = d as { _id: unknown } & Record<string, unknown>;
      return { id: String(_id), ...rest } as unknown as CostRollup;
    });
  }

  async markProcessed(correlationId: string): Promise<boolean> {
    try {
      await this.processed.insertOne({ _id: correlationId as never, at: new Date() });
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return false; // duplicate = already processed
      throw err;
    }
  }
}
