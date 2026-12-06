import type { Collection, Db } from 'mongodb';
import type { Policy, PolicyRepository } from '@promptshield/core';

/** Mongo-backed policy overlays (STORAGE=mongo). */
export class MongoPolicyRepository implements PolicyRepository {
  private readonly collection: Collection;

  constructor(db: Db) {
    this.collection = db.collection('policies');
  }

  async findForScope(organizationId: string, projectId?: string | null): Promise<Policy[]> {
    const docs = await this.collection
      .find({
        organizationId,
        $or: [
          { projectId: null },
          { projectId: { $exists: false } },
          { projectId: projectId ?? null },
        ],
      })
      .toArray();
    return docs.map((d) => {
      const { _id, ...rest } = d as { _id: unknown } & Record<string, unknown>;
      return { id: String(_id), ...rest } as unknown as Policy;
    });
  }

  async getOrgPolicy(organizationId: string): Promise<Policy | null> {
    const d = await this.collection.findOne({
      organizationId,
      $or: [{ projectId: null }, { projectId: { $exists: false } }],
    });
    if (!d) return null;
    const { _id, ...rest } = d as { _id: unknown } & Record<string, unknown>;
    return { id: String(_id), ...rest } as unknown as Policy;
  }

  async upsertOrgPolicy(policy: Policy): Promise<void> {
    const { id: _id, ...rest } = policy;
    await this.collection.updateOne(
      { organizationId: policy.organizationId, projectId: null },
      { $set: { ...rest, projectId: null } },
      { upsert: true },
    );
  }
}
