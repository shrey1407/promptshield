/**
 * aggregator — folds each completed/failed request into day + month cost rollups
 * (materialized views) so dashboards never scan the raw usage log. Idempotent by
 * correlationId so at-least-once delivery can't double-count. See docs/09-event-flow.md.
 */
import {
  type DomainEvent,
  type EventBus,
  type Logger,
  type RequestCompletedPayload,
  type RequestFailedPayload,
  type RollupDelta,
  type RollupRepository,
} from '@promptshield/core';

const dayPeriod = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const monthPeriod = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

export function registerAggregator(
  events: EventBus,
  rollups: RollupRepository,
  logger: Logger,
): void {
  events.subscribe('request.completed', async (event: DomainEvent) => {
    if (!(await rollups.markProcessed(event.correlationId ?? ''))) return;
    const p = event.payload as RequestCompletedPayload;
    await applyBoth(rollups, event.occurredAt, {
      organizationId: p.organizationId,
      provider: p.provider,
      projectId: p.projectId,
      userId: p.userId,
      model: p.model,
      requests: 1,
      cacheHits: p.cacheHit ? 1 : 0,
      errorCount: 0,
      promptTokens: p.usage.promptTokens,
      completionTokens: p.usage.completionTokens,
      costMicros: p.cost.amountMicros,
      currency: p.cost.currency,
      latencyMs: p.latencyMs,
    });
    logger.debug({ correlationId: p.correlationId }, 'rollup updated');
  });

  events.subscribe('request.failed', async (event: DomainEvent) => {
    if (!(await rollups.markProcessed(event.correlationId ?? ''))) return;
    const p = event.payload as RequestFailedPayload;
    await applyBoth(rollups, event.occurredAt, {
      organizationId: p.organizationId,
      provider: p.provider,
      projectId: p.projectId,
      userId: p.userId,
      model: p.model,
      requests: 1,
      cacheHits: 0,
      errorCount: 1,
      promptTokens: 0,
      completionTokens: 0,
      costMicros: 0,
      currency: 'USD',
      latencyMs: p.latencyMs,
    });
  });
}

type RollupBase = Omit<RollupDelta, 'dimension' | 'period'>;

async function applyBoth(rollups: RollupRepository, ms: number, base: RollupBase): Promise<void> {
  await rollups.increment({ ...base, dimension: 'day', period: dayPeriod(ms) });
  await rollups.increment({ ...base, dimension: 'month', period: monthPeriod(ms) });
}
