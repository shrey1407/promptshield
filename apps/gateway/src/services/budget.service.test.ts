import { describe, expect, it } from 'vitest';
import type { AuthPrincipal, Budget, Clock, EventBus } from '@promptshield/core';
import { BudgetExceededError, BudgetUnenforceableError } from '@promptshield/core';
import { InMemoryBudgetRepository } from '../infrastructure/budget/budget-repositories';
import { InMemorySpendStore } from '../infrastructure/budget/spend-store';
import { BudgetService } from './budget.service';

const noEvents: EventBus = { publish: async () => {}, subscribe: () => {} };

const principal: AuthPrincipal = {
  organizationId: 'org',
  projectId: 'proj',
  apiKeyId: 'key',
  userId: 'user',
  role: 'owner',
  scopes: [],
  allowedProviders: null,
};

function budget(limitMicros: number, onExceed: Budget['onExceed'] = 'block'): Budget {
  const now = new Date();
  return {
    id: 'b1',
    organizationId: 'org',
    projectId: null,
    window: 'daily',
    limitMicros,
    currency: 'USD',
    onExceed,
    thresholds: [0.8],
    createdAt: now,
    updatedAt: now,
  };
}

/** A clock the test moves by hand. */
function manualClock(iso: string): Clock & { set(iso: string): void } {
  let now = new Date(iso);
  return {
    now: () => now,
    set: (next) => {
      now = new Date(next);
    },
  };
}

async function service(
  limitMicros: number,
  opts: { onExceed?: Budget['onExceed']; clock?: Clock } = {},
) {
  const repo = new InMemoryBudgetRepository();
  await repo.insert(budget(limitMicros, opts.onExceed));
  const spend = new InMemorySpendStore();
  return { svc: new BudgetService(repo, spend, noEvents, opts.clock), spend };
}

describe('BudgetService (reserve-then-settle)', () => {
  it('blocks and refunds when a reservation would cross a hard cap', async () => {
    const { svc } = await service(1000);
    const r1 = await svc.reserve(principal, 600);
    await svc.settle(r1, 600); // actual == estimate

    await expect(svc.reserve(principal, 600)).rejects.toThrow(BudgetExceededError); // 600 + 600 > 1000

    // The blocked reservation was refunded, so 300 still fits under the cap.
    await expect(svc.reserve(principal, 300)).resolves.toBeDefined();
  });

  it('bounds concurrent overspend past a hard cap', async () => {
    const { svc } = await service(1000);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => svc.reserve(principal, 300)),
    );
    // 3 × 300 = 900 ≤ 1000; the rest are blocked + refunded.
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
  });

  it('does nothing when no budget applies', async () => {
    const svc = new BudgetService(
      new InMemoryBudgetRepository(),
      new InMemorySpendStore(),
      noEvents,
    );
    const r = await svc.reserve(principal, 10_000_000);
    expect(r.counters).toEqual([]);
  });

  it('settles the counter it reserved even when the request spans midnight', async () => {
    const clock = manualClock('2026-11-28T23:59:59.000Z');
    const { svc, spend } = await service(1_000_000, { clock });

    const reservation = await svc.reserve(principal, 500); // day N
    clock.set('2026-11-29T00:00:01.000Z'); // the provider answers after midnight
    await svc.settle(reservation, 200);

    // Day N holds exactly the actual spend; day N+1 was never touched (it used to go to −300
    // while day N stayed over-reserved at 500).
    expect(await spend.get('budget:b1:2026-11-28')).toBe(200);
    expect(await spend.get('budget:b1:2026-11-29')).toBe(0);
  });

  it('releases exactly what was reserved, across midnight too', async () => {
    const clock = manualClock('2026-11-28T23:59:59.000Z');
    const { svc, spend } = await service(1_000_000, { clock });

    const reservation = await svc.reserve(principal, 500);
    clock.set('2026-11-29T00:00:01.000Z');
    await svc.release(reservation);

    expect(await spend.get('budget:b1:2026-11-28')).toBe(0);
    expect(await spend.get('budget:b1:2026-11-29')).toBe(0);
  });

  it('closes a reservation at most once (a release after settle is a no-op)', async () => {
    const { svc, spend } = await service(1_000_000, {
      clock: manualClock('2026-11-28T12:00:00.000Z'),
    });
    const reservation = await svc.reserve(principal, 500);
    await svc.settle(reservation, 400);
    await svc.release(reservation);
    await svc.settle(reservation, 900);
    expect(await spend.get('budget:b1:2026-11-28')).toBe(400);
  });

  it('fails closed when a blocking budget applies and the model has no known price', async () => {
    const { svc, spend } = await service(1_000_000, {
      clock: manualClock('2026-11-28T12:00:00.000Z'),
    });
    await expect(
      svc.reserve(principal, 0, { provider: 'openrouter', model: 'some/unpriced-model' }),
    ).rejects.toThrow(BudgetUnenforceableError);
    await expect(
      svc.reserve(principal, 0, { provider: 'openrouter', model: 'some/unpriced-model' }),
    ).rejects.toThrow(/no pricing configured for model 'some\/unpriced-model'/);
    expect(await spend.get('budget:b1:2026-11-28')).toBe(0); // nothing reserved
  });

  it('lets an unpriced model through warn-only budgets (spend is flagged, not enforced)', async () => {
    const { svc } = await service(1_000_000, { onExceed: 'warn' });
    await expect(
      svc.reserve(principal, 0, { provider: 'openrouter', model: 'x' }),
    ).resolves.toBeDefined();
  });
});
