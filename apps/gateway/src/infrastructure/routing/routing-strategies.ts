/**
 * Built-in routing strategies. Each orders a candidate set; ChatService tries them in order
 * and falls back to the next on a retryable failure. See docs/07-provider-adapters.md §7.5
 * and docs/15-development-plan.md (P5.1).
 */
import type {
  RoutingCandidate,
  RoutingContext,
  RoutingStrategy,
  RoutingStrategyRegistry,
} from '@promptshield/core';

export class InMemoryRoutingStrategyRegistry implements RoutingStrategyRegistry {
  private readonly strategies = new Map<string, RoutingStrategy>();
  register(strategy: RoutingStrategy): void {
    this.strategies.set(strategy.name, strategy);
  }
  get(name: string): RoutingStrategy | undefined {
    return this.strategies.get(name);
  }
  list(): string[] {
    return [...this.strategies.keys()];
  }
}

const explicit: RoutingStrategy = { name: 'explicit', order: (c) => c };

// Same order as given; the value is that ChatService tries each candidate on failure.
const fallback: RoutingStrategy = { name: 'fallback', order: (c) => c };

const cheapest: RoutingStrategy = {
  name: 'cheapest',
  order: (c, ctx) =>
    [...c].sort((a, b) => ctx.costOf(a.provider, a.model) - ctx.costOf(b.provider, b.model)),
};

const fastest: RoutingStrategy = {
  name: 'fastest',
  order: (c, ctx) => [...c].sort((a, b) => ctx.latencyOf(a.provider) - ctx.latencyOf(b.provider)),
};

// Round-robin over candidates (load-balance); ties broken by a monotonic counter.
const balanced: RoutingStrategy = {
  name: 'balanced',
  order: (c: RoutingCandidate[], ctx: RoutingContext) => {
    if (c.length <= 1) return c;
    const start = ctx.nextTick() % c.length;
    return [...c.slice(start), ...c.slice(0, start)];
  },
};

export function registerBuiltInRoutingStrategies(registry: RoutingStrategyRegistry): void {
  for (const s of [explicit, fallback, cheapest, fastest, balanced]) registry.register(s);
}
