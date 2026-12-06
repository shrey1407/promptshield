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
    const p = event.payload as RequestCompletedPayload;
    await countOnce(
      rollups,
      event.correlationId ?? p.correlationId,
      bucketsFor(event.occurredAt, {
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
      }),
    );
    logger.debug({ correlationId: p.correlationId }, 'rollup updated');
  });

  events.subscribe('request.failed', async (event: DomainEvent) => {
    const p = event.payload as RequestFailedPayload;
    await countOnce(
      rollups,
      event.correlationId ?? p.correlationId,
      bucketsFor(event.occurredAt, {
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
      }),
    );
  });
}

type RollupBase = Omit<RollupDelta, 'dimension' | 'period'>;

const bucketsFor = (ms: number, base: RollupBase): RollupDelta[] => [
  { ...base, dimension: 'day', period: dayPeriod(ms) },
  { ...base, dimension: 'month', period: monthPeriod(ms) },
];

/**
 * Count one request at most once under at-least-once delivery. The increments land BEFORE the
 * correlationId is marked, so a failed write throws with the event unmarked and a redelivery
 * retries it (marking first would drop it for good). If marking then reports a duplicate — another
 * delivery already counted this request, possibly concurrently — the increments are reversed.
 * `markProcessed` is an atomic test-and-set, so this needs no extra read and holds under races.
 * A crash between the increments and the mark can still double-count: at-least-once, never lost.
 */
async function countOnce(
  rollups: RollupRepository,
  correlationId: string | undefined,
  deltas: RollupDelta[],
): Promise<void> {
  await applyAll(rollups, deltas);
  if (correlationId && !(await rollups.markProcessed(correlationId))) {
    await applyAll(rollups, deltas.map(negate));
  }
}

/** Apply every delta or none: if one write fails, revert the ones already applied, then rethrow. */
async function applyAll(rollups: RollupRepository, deltas: RollupDelta[]): Promise<void> {
  const applied: RollupDelta[] = [];
  try {
    for (const delta of deltas) {
      await rollups.increment(delta);
      applied.push(delta);
    }
  } catch (err) {
    await Promise.all(applied.map((d) => rollups.increment(negate(d)))).catch(() => undefined);
    throw err;
  }
}

/**
 * The inverse increment. Rollups are sums, so negating each summed field undoes a delta exactly;
 * the latency max can't be lowered, but re-applying an identical delta never raised it either.
 */
const negate = (d: RollupDelta): RollupDelta => ({
  ...d,
  requests: -d.requests,
  cacheHits: -d.cacheHits,
  errorCount: -d.errorCount,
  promptTokens: -d.promptTokens,
  completionTokens: -d.completionTokens,
  costMicros: -d.costMicros,
  latencyMs: -d.latencyMs,
});
