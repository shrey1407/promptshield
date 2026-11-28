/**
 * BudgetService — reserve-then-settle spend control. Pre-flight `reserve` adds the estimated
 * cost to the spend counter and blocks (refunding) when a hard cap would be crossed; post-flight
 * `settle` adjusts by (actual − estimate); `release` refunds a reservation on provider failure.
 * This bounds concurrent overspend past a hard cap. See docs/16-edge-cases.md#budget.
 */
import {
  type AuthPrincipal,
  type Budget,
  type BudgetRepository,
  type Clock,
  type EventBus,
  type SpendStore,
  type BudgetEventPayload,
  makeEvent,
  systemClock,
} from '@promptshield/core';

const DAY_TTL = 2 * 86_400;
const MONTH_TTL = 40 * 86_400;

export interface BudgetDecision {
  blocked: boolean;
  budget?: Budget;
}

export class BudgetService {
  constructor(
    private readonly budgets: BudgetRepository,
    private readonly spend: SpendStore,
    private readonly events: EventBus,
    private readonly clock: Clock = systemClock,
  ) {}

  async reserve(principal: AuthPrincipal, estimateMicros: number): Promise<BudgetDecision> {
    const applicable = await this.budgets.findForScope(principal.organizationId, principal.projectId);
    const reserved: Array<{ key: string; ttl: number }> = [];

    for (const b of applicable) {
      const period = this.period(b.window);
      const key = this.key(b, period);
      const ttl = this.ttl(b.window);
      const total = await this.spend.add(key, estimateMicros, ttl);
      reserved.push({ key, ttl });

      if (total > b.limitMicros) {
        if (b.onExceed === 'block') {
          // Refund everything reserved on this request, then block.
          for (const r of reserved) await this.spend.add(r.key, -estimateMicros, r.ttl);
          await this.emit(b, total, 'budget.exceeded');
          return { blocked: true, budget: b };
        }
        await this.emit(b, total, 'budget.exceeded'); // warn mode: allow but signal
      } else if (this.crossedThreshold(b, total, estimateMicros)) {
        await this.emit(b, total, 'budget.threshold');
      }
    }
    return { blocked: false };
  }

  async settle(principal: AuthPrincipal, estimateMicros: number, actualMicros: number): Promise<void> {
    const delta = actualMicros - estimateMicros;
    if (delta === 0) return;
    const applicable = await this.budgets.findForScope(principal.organizationId, principal.projectId);
    for (const b of applicable) {
      await this.spend.add(this.key(b, this.period(b.window)), delta, this.ttl(b.window));
    }
  }

  async release(principal: AuthPrincipal, estimateMicros: number): Promise<void> {
    const applicable = await this.budgets.findForScope(principal.organizationId, principal.projectId);
    for (const b of applicable) {
      await this.spend.add(this.key(b, this.period(b.window)), -estimateMicros, this.ttl(b.window));
    }
  }

  private period(window: Budget['window']): string {
    const iso = this.clock.now().toISOString();
    return window === 'daily' ? iso.slice(0, 10) : iso.slice(0, 7);
  }
  private key(b: Budget, period: string): string {
    return `budget:${b.id}:${period}`;
  }
  private ttl(window: Budget['window']): number {
    return window === 'daily' ? DAY_TTL : MONTH_TTL;
  }
  private crossedThreshold(b: Budget, total: number, estimateMicros: number): boolean {
    const before = total - estimateMicros;
    return b.thresholds.some((t) => {
      const mark = t * b.limitMicros;
      return before < mark && total >= mark;
    });
  }
  private async emit(b: Budget, spentMicros: number, name: 'budget.threshold' | 'budget.exceeded'): Promise<void> {
    const payload: BudgetEventPayload = {
      organizationId: b.organizationId,
      projectId: b.projectId ?? null,
      budgetId: b.id,
      window: b.window,
      limitMicros: b.limitMicros,
      spentMicros,
      pct: b.limitMicros > 0 ? spentMicros / b.limitMicros : 0,
      currency: b.currency,
    };
    await this.events.publish(makeEvent(name, b.organizationId, payload, this.clock.now().getTime()));
  }
}
