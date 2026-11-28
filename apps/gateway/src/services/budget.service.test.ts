import { describe, expect, it } from 'vitest';
import type { AuthPrincipal, Budget, EventBus } from '@promptshield/core';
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

function hardBudget(limitMicros: number): Budget {
  const now = new Date();
  return {
    id: 'b1',
    organizationId: 'org',
    projectId: null,
    window: 'daily',
    limitMicros,
    currency: 'USD',
    onExceed: 'block',
    thresholds: [0.8],
    createdAt: now,
    updatedAt: now,
  };
}

async function service(limitMicros: number) {
  const repo = new InMemoryBudgetRepository();
  await repo.insert(hardBudget(limitMicros));
  return new BudgetService(repo, new InMemorySpendStore(), noEvents);
}

describe('BudgetService (reserve-then-settle)', () => {
  it('blocks and refunds when a reservation would cross a hard cap', async () => {
    const svc = await service(1000);
    const r1 = await svc.reserve(principal, 600);
    expect(r1.blocked).toBe(false);
    await svc.settle(principal, 600, 600); // actual == estimate

    const r2 = await svc.reserve(principal, 600); // 600 + 600 > 1000
    expect(r2.blocked).toBe(true);

    // r2 was refunded, so 300 still fits under the cap.
    const r3 = await svc.reserve(principal, 300);
    expect(r3.blocked).toBe(false);
  });

  it('bounds concurrent overspend past a hard cap', async () => {
    const svc = await service(1000);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => svc.reserve(principal, 300)),
    );
    const allowed = results.filter((r) => !r.blocked).length;
    expect(allowed).toBe(3); // 3 × 300 = 900 ≤ 1000; the rest are blocked + refunded
  });

  it('does nothing when no budget applies', async () => {
    const svc = new BudgetService(new InMemoryBudgetRepository(), new InMemorySpendStore(), noEvents);
    const r = await svc.reserve(principal, 10_000_000);
    expect(r.blocked).toBe(false);
  });
});
