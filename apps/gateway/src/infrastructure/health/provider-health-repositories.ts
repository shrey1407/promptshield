import type { Collection, Db } from 'mongodb';
import type { ProviderHealth, ProviderHealthRepository } from '@promptshield/core';

/** In-memory latest-per-provider health snapshots. */
export class InMemoryProviderHealthRepository implements ProviderHealthRepository {
  private readonly byProvider = new Map<string, ProviderHealth>();
  async upsert(health: ProviderHealth): Promise<void> {
    this.byProvider.set(health.provider, health);
  }
  async latest(): Promise<ProviderHealth[]> {
    return [...this.byProvider.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  }
  async getByProvider(provider: string): Promise<ProviderHealth | null> {
    return this.byProvider.get(provider) ?? null;
  }
}

/** Mongo latest-per-provider snapshots (keyed by provider name). */
export class MongoProviderHealthRepository implements ProviderHealthRepository {
  private readonly collection: Collection;
  constructor(db: Db) {
    this.collection = db.collection('providerHealth');
  }
  async upsert(health: ProviderHealth): Promise<void> {
    const { id: _id, ...rest } = health;
    await this.collection.updateOne(
      { _id: health.provider as never },
      { $set: { ...rest, _id: health.provider } },
      { upsert: true },
    );
  }
  async latest(): Promise<ProviderHealth[]> {
    const docs = await this.collection.find({}).toArray();
    return docs.map(mapHealth).sort((a, b) => a.provider.localeCompare(b.provider));
  }
  async getByProvider(provider: string): Promise<ProviderHealth | null> {
    const doc = await this.collection.findOne({ _id: provider as never });
    return doc ? mapHealth(doc) : null;
  }
}

function mapHealth(doc: unknown): ProviderHealth {
  const { _id, ...rest } = doc as unknown as { _id: string } & Record<string, unknown>;
  return { id: _id, ...rest } as unknown as ProviderHealth;
}
