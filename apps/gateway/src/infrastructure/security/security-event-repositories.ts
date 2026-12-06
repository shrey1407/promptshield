import type { Collection, Db } from 'mongodb';
import type { SecurityEvent, SecurityEventRepository, SecurityFeedback } from '@promptshield/core';

export class InMemorySecurityEventRepository implements SecurityEventRepository {
  private readonly events: SecurityEvent[] = [];
  async insert(event: SecurityEvent): Promise<void> {
    this.events.push(event);
  }
  async list(organizationId: string, limit: number): Promise<SecurityEvent[]> {
    return this.events
      .filter((e) => e.organizationId === organizationId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }
  async findById(organizationId: string, id: string): Promise<SecurityEvent | null> {
    return this.events.find((e) => e.id === id && e.organizationId === organizationId) ?? null;
  }
  async addFeedback(
    organizationId: string,
    eventId: string,
    feedback: SecurityFeedback,
  ): Promise<boolean> {
    const event = this.events.find((e) => e.id === eventId && e.organizationId === organizationId);
    if (!event || event.feedback?.some((f) => f.userId === feedback.userId)) return false;
    event.feedback = [...(event.feedback ?? []), feedback];
    return true;
  }
}

export class MongoSecurityEventRepository implements SecurityEventRepository {
  private readonly collection: Collection;
  constructor(db: Db) {
    this.collection = db.collection('securityEvents');
  }
  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ organizationId: 1, createdAt: -1 } as never);
  }
  async insert(event: SecurityEvent): Promise<void> {
    const { id, ...rest } = event;
    await this.collection.insertOne({ _id: id as never, ...rest });
  }
  async list(organizationId: string, limit: number): Promise<SecurityEvent[]> {
    const docs = await this.collection
      .find({ organizationId } as never)
      .sort({ createdAt: -1 } as never)
      .limit(limit)
      .toArray();
    return docs.map((d) => {
      const { _id, ...rest } = d as unknown as { _id: string } & Record<string, unknown>;
      return { id: _id, ...rest } as unknown as SecurityEvent;
    });
  }
  async findById(organizationId: string, id: string): Promise<SecurityEvent | null> {
    const d = await this.collection.findOne({ _id: id as never, organizationId } as never);
    if (!d) return null;
    const { _id, ...rest } = d as unknown as { _id: string } & Record<string, unknown>;
    return { id: _id, ...rest } as unknown as SecurityEvent;
  }
  async addFeedback(
    organizationId: string,
    eventId: string,
    feedback: SecurityFeedback,
  ): Promise<boolean> {
    // The filter only matches while this user has no vote on the event, so the check and the push
    // are one atomic document update — concurrent duplicates can't both land.
    const res = await this.collection.updateOne(
      { _id: eventId, organizationId, 'feedback.userId': { $ne: feedback.userId } } as never,
      { $push: { feedback } } as never,
    );
    return res.modifiedCount === 1;
  }
}
