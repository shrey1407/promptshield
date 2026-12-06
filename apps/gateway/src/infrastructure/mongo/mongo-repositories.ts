/**
 * MongoDB repositories (STORAGE=mongo). Same ports as the in-memory versions, so nothing
 * in the application layer changes when you switch backends.
 */
import type { Collection, Db, Filter } from 'mongodb';
import type {
  ApiKey,
  ApiKeyRepository,
  Repository,
  RequestPage,
  RequestQuery,
  RequestRecord,
  RequestRepository,
  User,
  UserRepository,
} from '@promptshield/core';

function requestFilter(q: RequestQuery): Record<string, unknown> {
  const f: Record<string, unknown> = { organizationId: q.organizationId };
  if (q.projectId) f.projectId = q.projectId;
  if (q.provider) f.provider = q.provider;
  if (q.model) f.model = q.model;
  if (q.status) f.status = q.status;
  if (q.from || q.to) {
    const range: Record<string, Date> = {};
    if (q.from) range.$gte = q.from;
    if (q.to) range.$lte = q.to;
    f.createdAt = range;
  }
  return f;
}

type Doc<T> = Omit<T, 'id'> & { _id: string };

const toDoc = <T extends { id: string }>(entity: T): Doc<T> => {
  const { id, ...rest } = entity;
  return { _id: id, ...rest } as unknown as Doc<T>;
};

const fromDoc = <T extends { id: string }>(doc: unknown): T | null => {
  if (!doc) return null;
  const { _id, ...rest } = doc as { _id: string } & Record<string, unknown>;
  return { id: _id, ...rest } as unknown as T;
};

export class MongoRepository<T extends { id: string }> implements Repository<T> {
  protected readonly collection: Collection<Doc<T>>;

  constructor(db: Db, collectionName: string) {
    this.collection = db.collection<Doc<T>>(collectionName);
  }

  async findById(id: string): Promise<T | null> {
    const doc = await this.collection.findOne({ _id: id } as never);
    return fromDoc<T>(doc);
  }

  async insert(entity: T): Promise<T> {
    await this.collection.insertOne(toDoc(entity) as never);
    return entity;
  }

  async update(id: string, patch: Partial<T>): Promise<T | null> {
    const { id: _ignore, ...rest } = patch as Partial<T> & { id?: string };
    const doc = await this.collection.findOneAndUpdate(
      { _id: id } as never,
      { $set: rest as never },
      { returnDocument: 'after' },
    );
    return fromDoc<T>(doc);
  }

  async delete(id: string): Promise<boolean> {
    const res = await this.collection.deleteOne({ _id: id } as never);
    return res.deletedCount === 1;
  }
}

export class MongoApiKeyRepository extends MongoRepository<ApiKey> implements ApiKeyRepository {
  constructor(db: Db) {
    super(db, 'apiKeys');
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ hash: 1 } as never, { unique: true });
    await this.collection.createIndex({ organizationId: 1, projectId: 1 } as never);
  }

  async findByHash(hash: string): Promise<ApiKey | null> {
    const doc = await this.collection.findOne({ hash } as never);
    return fromDoc<ApiKey>(doc);
  }

  async listByOrganization(organizationId: string): Promise<ApiKey[]> {
    const docs = await this.collection
      .find({ organizationId } as never)
      .sort({ createdAt: -1 } as never)
      .toArray();
    return docs.map((d) => fromDoc<ApiKey>(d)).filter((k): k is ApiKey => k !== null);
  }
}

export class MongoUserRepository extends MongoRepository<User> implements UserRepository {
  constructor(db: Db) {
    super(db, 'users');
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ email: 1 } as never, { unique: true });
  }

  async findByEmail(email: string): Promise<User | null> {
    const doc = await this.collection.findOne({ email: email.trim().toLowerCase() } as never);
    return fromDoc<User>(doc);
  }

  async listByOrganization(organizationId: string): Promise<User[]> {
    const docs = await this.collection
      .find({ organizationId } as never)
      .sort({ createdAt: 1 } as never)
      .toArray();
    return docs.map((d) => fromDoc<User>(d)).filter((u): u is User => u !== null);
  }
}

export class MongoRequestRepository
  extends MongoRepository<RequestRecord>
  implements RequestRepository
{
  constructor(db: Db) {
    super(db, 'requests');
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ correlationId: 1 } as never, { unique: true });
    await this.collection.createIndex({ organizationId: 1, createdAt: -1 } as never);
    await this.collection.createIndex({ projectId: 1, createdAt: -1 } as never);
  }

  async upsertByCorrelationId(record: RequestRecord): Promise<void> {
    // Idempotent write — at-least-once event delivery must not double-count.
    await this.collection.updateOne(
      { correlationId: record.correlationId } as never,
      { $setOnInsert: toDoc(record) as never },
      { upsert: true },
    );
  }

  async list(query: RequestQuery, limit: number, cursor?: string): Promise<RequestPage> {
    const filter = requestFilter(query) as Filter<Doc<RequestRecord>>;
    if (cursor) {
      (filter as Record<string, unknown>).createdAt = {
        ...((filter as Record<string, { $lt?: Date }>).createdAt ?? {}),
        $lt: new Date(cursor),
      };
    }
    const docs = await this.collection
      .find(filter)
      .sort({ createdAt: -1 } as never)
      .limit(limit + 1)
      .toArray();
    const hasMore = docs.length > limit;
    const items = docs.slice(0, limit).map((d) => fromDoc<RequestRecord>(d)!);
    const nextCursor =
      hasMore && items.length > 0 ? items[items.length - 1]!.createdAt.toISOString() : null;
    return { items, nextCursor };
  }

  async topByCost(query: RequestQuery, limit: number): Promise<RequestRecord[]> {
    const docs = await this.collection
      .find(requestFilter(query) as Filter<Doc<RequestRecord>>)
      .sort({ 'cost.amountMicros': -1 } as never)
      .limit(limit)
      .toArray();
    return docs.map((d) => fromDoc<RequestRecord>(d)!);
  }

  async latencies(query: RequestQuery, cap: number): Promise<number[]> {
    const docs = await this.collection
      .find(requestFilter(query) as Filter<Doc<RequestRecord>>, { projection: { latencyMs: 1 } })
      .limit(cap)
      .toArray();
    return docs.map((d) => (d as { latencyMs?: number }).latencyMs ?? 0);
  }

  async deleteByUser(organizationId: string, userId: string): Promise<number> {
    const res = await this.collection.deleteMany({ organizationId, userId } as never);
    return res.deletedCount ?? 0;
  }
}
