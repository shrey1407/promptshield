import { beforeEach, describe, expect, it } from 'vitest';
import {
  type DomainEvent,
  type EventBus,
  type EventHandler,
  type EventName,
  type Logger,
  type RequestCompletedPayload,
  type RequestFailedPayload,
  type RollupDelta,
  makeEvent,
} from '@promptshield/core';
import { InMemoryRollupRepository } from '../infrastructure/analytics/in-memory-rollup-repository';
import { registerAggregator } from './aggregator';

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };
const AT = Date.parse('2026-03-15T12:00:00Z');

const tenant = {
  organizationId: 'org_1',
  projectId: 'proj_1',
  apiKeyId: 'key_1',
  userId: 'user_1',
};

const completed = (correlationId = 'corr_1'): DomainEvent =>
  makeEvent<RequestCompletedPayload>(
    'request.completed',
    'org_1',
    {
      ...tenant,
      correlationId,
      provider: 'mock',
      model: 'mock-1',
      status: 'success',
      cacheHit: false,
      latencyMs: 40,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      cost: { amountMicros: 300, currency: 'USD' },
    },
    AT,
    correlationId,
  );

/** Records call order and fails the increments chosen by 1-based call number. */
class SpyRollups extends InMemoryRollupRepository {
  readonly calls: string[] = [];
  readonly failOnCall = new Set<number>();
  private increments = 0;

  override async increment(d: RollupDelta): Promise<void> {
    this.increments += 1;
    this.calls.push(`increment:${d.dimension}`);
    if (this.failOnCall.has(this.increments)) throw new Error('rollup store unavailable');
    return super.increment(d);
  }

  override async markProcessed(correlationId: string): Promise<boolean> {
    this.calls.push('markProcessed');
    return super.markProcessed(correlationId);
  }
}

async function totals(rollups: InMemoryRollupRepository, dimension: 'day' | 'month') {
  const rows = await rollups.query({ organizationId: 'org_1', dimension });
  return rows.reduce(
    (t, r) => ({
      requests: t.requests + r.requests,
      errorCount: t.errorCount + r.errorCount,
      costMicros: t.costMicros + r.costMicros,
      latencySumMs: t.latencySumMs + r.latencySumMs,
    }),
    { requests: 0, errorCount: 0, costMicros: 0, latencySumMs: 0 },
  );
}

const ONE_REQUEST = { requests: 1, errorCount: 0, costMicros: 300, latencySumMs: 40 };
const NOTHING = { requests: 0, errorCount: 0, costMicros: 0, latencySumMs: 0 };

describe('aggregator — at-least-once delivery, each request counted once', () => {
  let rollups: SpyRollups;
  let deliver: (event: DomainEvent) => Promise<void>;

  beforeEach(() => {
    rollups = new SpyRollups();
    const handlers = new Map<EventName, EventHandler>();
    const bus: EventBus = {
      publish: async () => undefined,
      subscribe: (name, h) => void handlers.set(name, h),
    };
    registerAggregator(bus, rollups, silent);
    deliver = async (event) => handlers.get(event.name)!(event);
  });

  it('applies the increments before marking the event processed', async () => {
    await deliver(completed());
    expect(rollups.calls).toEqual(['increment:day', 'increment:month', 'markProcessed']);
  });

  it('leaves a failed write unmarked, so the redelivery is counted', async () => {
    rollups.failOnCall.add(1);
    await expect(deliver(completed())).rejects.toThrow('rollup store unavailable');
    expect(rollups.calls).not.toContain('markProcessed');

    await deliver(completed());
    expect(await totals(rollups, 'day')).toEqual(ONE_REQUEST);
    expect(await totals(rollups, 'month')).toEqual(ONE_REQUEST);
  });

  it('reverts the day bucket when the month write fails, so the retry does not double it', async () => {
    rollups.failOnCall.add(2);
    await expect(deliver(completed())).rejects.toThrow('rollup store unavailable');
    expect(await totals(rollups, 'day')).toEqual(NOTHING);

    await deliver(completed());
    expect(await totals(rollups, 'day')).toEqual(ONE_REQUEST);
    expect(await totals(rollups, 'month')).toEqual(ONE_REQUEST);
  });

  it('nets a duplicate delivery to zero', async () => {
    await deliver(completed());
    await deliver(completed());
    expect(await totals(rollups, 'day')).toEqual(ONE_REQUEST);
    expect(await totals(rollups, 'month')).toEqual(ONE_REQUEST);
  });

  it('counts an event once even when two deliveries race', async () => {
    await Promise.all([deliver(completed()), deliver(completed())]);
    expect(await totals(rollups, 'day')).toEqual(ONE_REQUEST);
  });

  it('counts distinct requests separately and failures as errors', async () => {
    await deliver(completed('corr_1'));
    await deliver(completed('corr_2'));
    await deliver(
      makeEvent<RequestFailedPayload>(
        'request.failed',
        'org_1',
        {
          ...tenant,
          correlationId: 'corr_3',
          provider: 'mock',
          model: 'mock-1',
          latencyMs: 10,
          error: { type: 'provider_error', code: 'PROVIDER_ERROR' },
        },
        AT,
        'corr_3',
      ),
    );
    expect(await totals(rollups, 'day')).toEqual({
      requests: 3,
      errorCount: 1,
      costMicros: 600,
      latencySumMs: 90,
    });
  });
});
