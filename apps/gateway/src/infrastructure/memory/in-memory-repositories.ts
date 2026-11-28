/**
 * In-memory repositories — the default backend (STORAGE=memory) and the fake used in tests.
 * Prove the repository ports work without a database; swapped for Mongo via config.
 */
import type {
  ApiKey,
  ApiKeyRepository,
  RequestPage,
  RequestQuery,
  RequestRecord,
  RequestRepository,
  Repository,
  User,
  UserRepository,
} from '@promptshield/core';

function matchesQuery(r: RequestRecord, q: RequestQuery): boolean {
  if (r.organizationId !== q.organizationId) return false;
  if (q.projectId && r.projectId !== q.projectId) return false;
  if (q.provider && r.provider !== q.provider) return false;
  if (q.model && r.model !== q.model) return false;
  if (q.status && r.status !== q.status) return false;
  if (q.from && r.createdAt < q.from) return false;
  if (q.to && r.createdAt > q.to) return false;
  return true;
}

export class InMemoryRepository<T extends { id: string }> implements Repository<T> {
  protected readonly store = new Map<string, T>();

  async findById(id: string): Promise<T | null> {
    return this.store.get(id) ?? null;
  }

  async insert(entity: T): Promise<T> {
    this.store.set(entity.id, entity);
    return entity;
  }

  async update(id: string, patch: Partial<T>): Promise<T | null> {
    const existing = this.store.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    this.store.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    return this.store.delete(id);
  }
}

export class InMemoryApiKeyRepository
  extends InMemoryRepository<ApiKey>
  implements ApiKeyRepository
{
  async findByHash(hash: string): Promise<ApiKey | null> {
    for (const key of this.store.values()) {
      if (key.hash === hash) return key;
    }
    return null;
  }

  async listByOrganization(organizationId: string): Promise<ApiKey[]> {
    return [...this.store.values()]
      .filter((k) => k.organizationId === organizationId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }
}

export class InMemoryUserRepository extends InMemoryRepository<User> implements UserRepository {
  async findByEmail(email: string): Promise<User | null> {
    const target = email.trim().toLowerCase();
    for (const u of this.store.values()) {
      if (u.email.toLowerCase() === target) return u;
    }
    return null;
  }

  async listByOrganization(organizationId: string): Promise<User[]> {
    return [...this.store.values()]
      .filter((u) => u.organizationId === organizationId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }
}

export class InMemoryRequestRepository
  extends InMemoryRepository<RequestRecord>
  implements RequestRepository
{
  private readonly byCorrelation = new Map<string, string>();

  async upsertByCorrelationId(record: RequestRecord): Promise<void> {
    // Idempotent: at-least-once event delivery must not double-write.
    const existingId = this.byCorrelation.get(record.correlationId);
    if (existingId) return;
    this.byCorrelation.set(record.correlationId, record.id);
    this.store.set(record.id, record);
  }

  async list(query: RequestQuery, limit: number, cursor?: string): Promise<RequestPage> {
    const cursorTime = cursor ? new Date(cursor).getTime() : Infinity;
    const rows = [...this.store.values()]
      .filter((r) => matchesQuery(r, query) && r.createdAt.getTime() < cursorTime)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const items = rows.slice(0, limit);
    const nextCursor =
      rows.length > limit && items.length > 0
        ? items[items.length - 1]!.createdAt.toISOString()
        : null;
    return { items, nextCursor };
  }

  async topByCost(query: RequestQuery, limit: number): Promise<RequestRecord[]> {
    return [...this.store.values()]
      .filter((r) => matchesQuery(r, query))
      .sort((a, b) => b.cost.amountMicros - a.cost.amountMicros)
      .slice(0, limit);
  }

  async latencies(query: RequestQuery, cap: number): Promise<number[]> {
    return [...this.store.values()]
      .filter((r) => matchesQuery(r, query))
      .slice(0, cap)
      .map((r) => r.latencyMs);
  }

  async deleteByUser(organizationId: string, userId: string): Promise<number> {
    let removed = 0;
    for (const [id, r] of this.store) {
      if (r.organizationId === organizationId && r.userId === userId) {
        this.store.delete(id);
        this.byCorrelation.delete(r.correlationId);
        removed += 1;
      }
    }
    return removed;
  }

  /** Test/inspection helper. */
  all(): RequestRecord[] {
    return [...this.store.values()];
  }
}
