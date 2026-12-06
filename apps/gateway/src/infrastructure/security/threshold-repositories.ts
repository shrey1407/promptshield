/**
 * Persistence for the adaptive-threshold feedback loop: per-(organization, category) learned
 * redact thresholds. One document per org holding a { category: {value, samples} } map — small,
 * hot, read once per scan (cached by ThresholdService). See services/threshold.service.ts.
 */
import type { Collection, Db } from 'mongodb';
import type { LearnedThreshold, SecurityCategory, ThresholdRepository } from '@promptshield/core';

type LearnedMap = Partial<Record<SecurityCategory, LearnedThreshold>>;

export class InMemoryThresholdRepository implements ThresholdRepository {
  private readonly byOrg = new Map<string, LearnedMap>();
  async get(organizationId: string): Promise<LearnedMap> {
    return { ...(this.byOrg.get(organizationId) ?? {}) };
  }
  async set(
    organizationId: string,
    category: SecurityCategory,
    learned: LearnedThreshold,
  ): Promise<void> {
    const m = this.byOrg.get(organizationId) ?? {};
    m[category] = learned;
    this.byOrg.set(organizationId, m);
  }
  async clear(organizationId: string, category: SecurityCategory): Promise<void> {
    const m = this.byOrg.get(organizationId);
    if (m) delete m[category];
  }
}

export class MongoThresholdRepository implements ThresholdRepository {
  private readonly collection: Collection;
  constructor(db: Db) {
    this.collection = db.collection('securityThresholds');
  }
  async get(organizationId: string): Promise<LearnedMap> {
    const doc = (await this.collection.findOne({ _id: organizationId as never })) as {
      thresholds?: LearnedMap;
    } | null;
    return doc?.thresholds ?? {};
  }
  async set(
    organizationId: string,
    category: SecurityCategory,
    learned: LearnedThreshold,
  ): Promise<void> {
    await this.collection.updateOne(
      { _id: organizationId as never },
      { $set: { [`thresholds.${category}`]: learned } as never },
      { upsert: true },
    );
  }
  async clear(organizationId: string, category: SecurityCategory): Promise<void> {
    await this.collection.updateOne(
      { _id: organizationId as never },
      { $unset: { [`thresholds.${category}`]: '' } as never },
    );
  }
}
