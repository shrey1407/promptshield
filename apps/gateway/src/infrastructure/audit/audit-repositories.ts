import type { Collection, Db } from 'mongodb';
import type { AuditLog, AuditRepository } from '@promptshield/core';

export class InMemoryAuditRepository implements AuditRepository {
  private readonly logs: AuditLog[] = [];
  async insert(log: AuditLog): Promise<void> {
    this.logs.push(log);
  }
  async list(organizationId: string, limit: number): Promise<AuditLog[]> {
    return this.logs
      .filter((l) => l.organizationId === organizationId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }
}

export class MongoAuditRepository implements AuditRepository {
  private readonly collection: Collection;
  constructor(db: Db) {
    this.collection = db.collection('auditLogs');
  }
  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ organizationId: 1, createdAt: -1 } as never);
  }
  async insert(log: AuditLog): Promise<void> {
    const { id, ...rest } = log;
    await this.collection.insertOne({ _id: id as never, ...rest });
  }
  async list(organizationId: string, limit: number): Promise<AuditLog[]> {
    const docs = await this.collection
      .find({ organizationId } as never)
      .sort({ createdAt: -1 } as never)
      .limit(limit)
      .toArray();
    return docs.map((d) => {
      const { _id, ...rest } = d as unknown as { _id: string } & Record<string, unknown>;
      return { id: _id, ...rest } as unknown as AuditLog;
    });
  }
}
