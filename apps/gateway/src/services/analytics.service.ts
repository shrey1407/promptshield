/**
 * AnalyticsService — reads pre-aggregated rollups (materialized views) for fast dashboards,
 * and the raw usage log only for percentiles + top-N. Never scans raw rows for totals.
 * See docs/05-database-design.md and docs/15-development-plan.md (P2.2/P2.3/P2.6).
 */
import {
  type Clock,
  type CostRollup,
  type RequestRecord,
  type RollupRepository,
  type RequestRepository,
  type RequestQuery,
  type RequestPage,
  systemClock,
} from '@promptshield/core';

export type GroupBy = 'provider' | 'projectId' | 'userId' | 'model';

interface Agg {
  requests: number;
  costMicros: number;
  promptTokens: number;
  completionTokens: number;
  cacheHits: number;
  errorCount: number;
  latencySumMs: number;
  latencyMaxMs: number;
  currency: string;
}

const zero = (): Agg => ({
  requests: 0,
  costMicros: 0,
  promptTokens: 0,
  completionTokens: 0,
  cacheHits: 0,
  errorCount: 0,
  latencySumMs: 0,
  latencyMaxMs: 0,
  currency: 'USD',
});

function fold(acc: Agg, r: CostRollup): Agg {
  acc.requests += r.requests;
  acc.costMicros += r.costMicros;
  acc.promptTokens += r.promptTokens;
  acc.completionTokens += r.completionTokens;
  acc.cacheHits += r.cacheHits;
  acc.errorCount += r.errorCount;
  acc.latencySumMs += r.latencySumMs;
  acc.latencyMaxMs = Math.max(acc.latencyMaxMs, r.latencyMaxMs);
  acc.currency = r.currency || acc.currency;
  return acc;
}

export class AnalyticsService {
  private readonly clock: Clock;

  constructor(
    private readonly rollups: RollupRepository,
    private readonly requests: RequestRepository,
    clock: Clock = systemClock,
  ) {
    this.clock = clock;
  }

  async overview(organizationId: string, from: string, to: string) {
    const rows = await this.rollups.query({ organizationId, dimension: 'day', from, to });
    const a = rows.reduce(fold, zero());
    return {
      requests: a.requests,
      cost: { amountMicros: a.costMicros, currency: a.currency },
      promptTokens: a.promptTokens,
      completionTokens: a.completionTokens,
      totalTokens: a.promptTokens + a.completionTokens,
      cacheHits: a.cacheHits,
      cacheHitRate: a.requests ? a.cacheHits / a.requests : 0,
      errorCount: a.errorCount,
      errorRate: a.requests ? a.errorCount / a.requests : 0,
      avgLatencyMs: a.requests ? Math.round(a.latencySumMs / a.requests) : 0,
      maxLatencyMs: a.latencyMaxMs,
    };
  }

  async usageTimeseries(organizationId: string, from: string, to: string) {
    const rows = await this.rollups.query({ organizationId, dimension: 'day', from, to });
    const byPeriod = new Map<string, Agg>();
    for (const r of rows) {
      byPeriod.set(r.period, fold(byPeriod.get(r.period) ?? zero(), r));
    }
    return [...byPeriod.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([period, a]) => ({
        period,
        requests: a.requests,
        costMicros: a.costMicros,
        promptTokens: a.promptTokens,
        completionTokens: a.completionTokens,
        totalTokens: a.promptTokens + a.completionTokens,
        cacheHits: a.cacheHits,
      }));
  }

  async costBreakdown(organizationId: string, from: string, to: string, groupBy: GroupBy) {
    const rows = await this.rollups.query({ organizationId, dimension: 'day', from, to });
    const byKey = new Map<string, Agg>();
    for (const r of rows) {
      const key = String(r[groupBy] ?? 'unknown');
      byKey.set(key, fold(byKey.get(key) ?? zero(), r));
    }
    return [...byKey.entries()]
      .map(([key, a]) => ({
        key,
        costMicros: a.costMicros,
        requests: a.requests,
        totalTokens: a.promptTokens + a.completionTokens,
      }))
      .sort((a, b) => b.costMicros - a.costMicros);
  }

  async latency(organizationId: string, from: string, to: string) {
    const rows = await this.rollups.query({ organizationId, dimension: 'day', from, to });
    const a = rows.reduce(fold, zero());
    const samples = await this.requests.latencies(
      { organizationId, from: startOf(from), to: endOf(to) },
      5000,
    );
    return {
      avgLatencyMs: a.requests ? Math.round(a.latencySumMs / a.requests) : 0,
      p95LatencyMs: percentile(samples, 95),
      p99LatencyMs: percentile(samples, 99),
      maxLatencyMs: a.latencyMaxMs,
      sampleSize: samples.length,
    };
  }

  async forecast(organizationId: string) {
    const now = this.clock.now();
    const month = now.toISOString().slice(0, 7);
    const rows = await this.rollups.query({
      organizationId,
      dimension: 'month',
      from: month,
      to: month,
    });
    const a = rows.reduce(fold, zero());
    const daysElapsed = now.getUTCDate();
    const daysInMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const projectedMicros =
      daysElapsed > 0 ? Math.round((a.costMicros / daysElapsed) * daysInMonth) : 0;
    return {
      month,
      monthToDateMicros: a.costMicros,
      projectedMicros,
      currency: a.currency,
      daysElapsed,
      daysInMonth,
    };
  }

  async topTeams(organizationId: string, from: string, to: string, limit: number) {
    return (await this.costBreakdown(organizationId, from, to, 'projectId')).slice(0, limit);
  }

  async topRequests(
    organizationId: string,
    from: string,
    to: string,
    limit: number,
  ): Promise<RequestRecord[]> {
    return this.requests.topByCost({ organizationId, from: startOf(from), to: endOf(to) }, limit);
  }

  logs(query: RequestQuery, limit: number, cursor?: string): Promise<RequestPage> {
    return this.requests.list(query, limit, cursor);
  }
}

function startOf(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}
function endOf(date: string): Date {
  return new Date(`${date}T23:59:59.999Z`);
}
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}
