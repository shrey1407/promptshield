import type { CostRollup, RollupDelta, RollupQuery, RollupRepository } from '@promptshield/core';

/** In-memory pre-aggregated rollups + processed-event guard. */
export class InMemoryRollupRepository implements RollupRepository {
  private readonly rollups = new Map<string, CostRollup>();
  private readonly processed = new Set<string>();

  private keyOf(d: {
    dimension: string;
    period: string;
    provider: string;
    projectId: string;
    userId: string;
    model: string;
  }): string {
    return `${d.dimension}:${d.period}:${d.provider}:${d.projectId}:${d.userId}:${d.model}`;
  }

  async increment(d: RollupDelta): Promise<void> {
    const key = this.keyOf(d);
    const now = new Date();
    const r =
      this.rollups.get(key) ??
      ({
        id: key,
        organizationId: d.organizationId,
        dimension: d.dimension,
        period: d.period,
        provider: d.provider,
        projectId: d.projectId,
        userId: d.userId,
        model: d.model,
        requests: 0,
        cacheHits: 0,
        errorCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        costMicros: 0,
        currency: d.currency,
        latencySumMs: 0,
        latencyMaxMs: 0,
        updatedAt: now,
      } as CostRollup);

    r.requests += d.requests;
    r.cacheHits += d.cacheHits;
    r.errorCount += d.errorCount;
    r.promptTokens += d.promptTokens;
    r.completionTokens += d.completionTokens;
    r.costMicros += d.costMicros;
    r.latencySumMs += d.latencyMs;
    r.latencyMaxMs = Math.max(r.latencyMaxMs, d.latencyMs);
    r.updatedAt = now;
    this.rollups.set(key, r);
  }

  async query(q: RollupQuery): Promise<CostRollup[]> {
    return [...this.rollups.values()].filter(
      (r) =>
        r.organizationId === q.organizationId &&
        r.dimension === q.dimension &&
        (!q.from || r.period >= q.from) &&
        (!q.to || r.period <= q.to) &&
        (!q.provider || r.provider === q.provider) &&
        (!q.projectId || r.projectId === q.projectId) &&
        (!q.userId || r.userId === q.userId) &&
        (!q.model || r.model === q.model),
    );
  }

  async markProcessed(correlationId: string): Promise<boolean> {
    if (this.processed.has(correlationId)) return false;
    this.processed.add(correlationId);
    return true;
  }
}
