/**
 * BudgetService — reserve-then-settle spend control. Pre-flight `reserve` adds the estimated cost
 * to every applicable spend counter and blocks (refunding) when a hard cap would be crossed. It
 * returns a handle naming exactly the counters and amounts it touched; post-flight `settle` adjusts
 * those counters by (actual − estimate) and `release` refunds them. Neither re-derives the period
 * nor re-queries budgets, so a request that spans midnight (or a budget edited mid-flight) can't
 * drift the counters. This bounds concurrent overspend past a hard cap. See docs/16-edge-cases.md §budget.
 */
import {
  type AuthPrincipal,
  type Budget,
  type BudgetRepository,
  type Clock,
  type EventBus,
  type SpendStore,
  type BudgetEventPayload,
  BudgetExceededError,
  BudgetUnenforceableError,
  makeEvent,
  systemClock,
} from '@promptshield/core';

const DAY_TTL = 2 * 86_400;
const MONTH_TTL = 40 * 86_400;

/** One spend counter a reservation incremented, and by exactly how much. */
export interface ReservedCounter {
  key: string;
  ttlSeconds: number;
  micros: number;
}

/** Returned by reserve(); settle()/release() act on exactly these counters, at most once. */
export interface BudgetReservation {
  readonly counters: readonly ReservedCounter[];
}

/** A routing target whose model has no known price, so its spend would be recorded as $0. */
export interface UnpricedTarget {
  provider: string;
  model: string;
}

export class BudgetService {
  /** Reservations already settled or released: closing twice is a no-op, never a double count. */
  private readonly closed = new WeakSet<BudgetReservation>();

  constructor(
    private readonly budgets: BudgetRepository,
    private readonly spend: SpendStore,
    private readonly events: EventBus,
    private readonly clock: Clock = systemClock,
  ) {}

  /**
   * Reserve `estimateMicros` against every budget that applies to the principal.
   * Throws BudgetExceededError when a blocking cap would be crossed (after refunding what this call
   * reserved), and BudgetUnenforceableError when a blocking budget applies but `unpriced` names a
   * model with no known price: its spend can't be metered, so the cap fails closed.
   */
  async reserve(
    principal: AuthPrincipal,
    estimateMicros: number,
    unpriced?: UnpricedTarget,
  ): Promise<BudgetReservation> {
    const applicable = await this.budgets.findForScope(
      principal.organizationId,
      principal.projectId,
    );

    const blocking = unpriced ? applicable.find((b) => b.onExceed === 'block') : undefined;
    if (unpriced && blocking) {
      throw new BudgetUnenforceableError(
        `no pricing configured for model '${unpriced.model}' (provider '${unpriced.provider}'), so the ` +
          `${blocking.window} spend cap can't be enforced — use a priced model or switch the budget to warn`,
      );
    }

    const now = this.clock.now();
    const counters: ReservedCounter[] = [];
    for (const b of applicable) {
      const counter = {
        key: this.key(b, now),
        ttlSeconds: this.ttl(b.window),
        micros: estimateMicros,
      };
      const total = await this.spend.add(counter.key, counter.micros, counter.ttlSeconds);
      counters.push(counter);

      if (total > b.limitMicros) {
        if (b.onExceed === 'block') {
          await this.refund(counters); // nothing of this request stays reserved
          await this.emit(b, total, 'budget.exceeded');
          throw new BudgetExceededError(
            `${b.window} budget exceeded for this ${b.projectId ? 'project' : 'organization'}`,
          );
        }
        await this.emit(b, total, 'budget.exceeded'); // warn mode: allow but signal
      } else if (this.crossedThreshold(b, total, estimateMicros)) {
        await this.emit(b, total, 'budget.threshold');
      }
    }
    return { counters };
  }

  /** Correct the reserved counters to the actual spend. No-op if the reservation is already closed. */
  async settle(reservation: BudgetReservation, actualMicros: number): Promise<void> {
    if (!this.close(reservation)) return;
    for (const c of reservation.counters) {
      const delta = actualMicros - c.micros;
      if (delta !== 0) await this.spend.add(c.key, delta, c.ttlSeconds);
    }
  }

  /** Refund the reservation (nothing was spent). No-op if the reservation is already closed. */
  async release(reservation: BudgetReservation): Promise<void> {
    if (!this.close(reservation)) return;
    await this.refund(reservation.counters);
  }

  private close(reservation: BudgetReservation): boolean {
    if (this.closed.has(reservation)) return false;
    this.closed.add(reservation);
    return true;
  }

  private async refund(counters: readonly ReservedCounter[]): Promise<void> {
    for (const c of counters) await this.spend.add(c.key, -c.micros, c.ttlSeconds);
  }

  private key(b: Budget, now: Date): string {
    const iso = now.toISOString();
    return `budget:${b.id}:${b.window === 'daily' ? iso.slice(0, 10) : iso.slice(0, 7)}`;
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
  private async emit(
    b: Budget,
    spentMicros: number,
    name: 'budget.threshold' | 'budget.exceeded',
  ): Promise<void> {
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
    await this.events.publish(
      makeEvent(name, b.organizationId, payload, this.clock.now().getTime()),
    );
  }
}
