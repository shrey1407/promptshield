/**
 * RoutingService — resolves a request to an ordered list of (provider, model) candidates using
 * the requested (or default) strategy, backed by live health latency and pricing. ChatService
 * tries candidates in order with fallback. See docs/15-development-plan.md (P5.1/P5.2).
 */
import {
  type NormalizedChatRequest,
  type ProviderHealth,
  type ProviderHealthRepository,
  type ProviderRegistry,
  type RoutingCandidate,
  type RoutingContext,
  type RoutingStrategyName,
  type RoutingStrategyRegistry,
} from '@promptshield/core';

/** Unavailable providers rank after everything else. */
const UNAVAILABLE = Number.POSITIVE_INFINITY;
/** No measurement yet: after every measured provider, but ahead of unavailable ones. */
const NO_DATA = Number.MAX_SAFE_INTEGER;
const NOMINAL_USAGE = { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 };

/** Latency rank from a health snapshot (see RoutingContext.latencyOf). */
function latencyRank(h: ProviderHealth): number {
  // Anything other than healthy/degraded (down, unconfigured, …) can't serve the request.
  if (h.status !== 'healthy' && h.status !== 'degraded') return UNAVAILABLE;
  // Some adapters report 0 without probing — that's "no data", not "instant".
  return h.latencyMs > 0 ? h.latencyMs : NO_DATA;
}

export class RoutingService {
  private tick = 0;

  constructor(
    private readonly strategies: RoutingStrategyRegistry,
    private readonly registry: ProviderRegistry,
    private readonly healthRepo: ProviderHealthRepository,
    private readonly defaultStrategy: RoutingStrategyName,
  ) {}

  async candidates(req: NormalizedChatRequest): Promise<RoutingCandidate[]> {
    const set: RoutingCandidate[] =
      req.routing?.candidates && req.routing.candidates.length > 0
        ? req.routing.candidates
        : [{ provider: req.provider, model: req.model }];
    if (set.length <= 1) return set;

    const name = req.routing?.strategy ?? this.defaultStrategy;
    const strategy = this.strategies.get(name) ?? this.strategies.get('explicit')!;

    const snapshots = await this.healthRepo.latest();
    const latency = new Map(snapshots.map((h) => [h.provider, latencyRank(h)]));

    const ctx: RoutingContext = {
      latencyOf: (provider) => latency.get(provider) ?? NO_DATA,
      costOf: (provider, model) => {
        try {
          const adapter = this.registry.create(provider, {});
          // An unknown price falls back to $0 — rank it last instead of "cheapest".
          if (adapter.hasPricing?.(model) === false) return Number.POSITIVE_INFINITY;
          return adapter.estimateCost(NOMINAL_USAGE, model).amountMicros;
        } catch {
          return Number.POSITIVE_INFINITY;
        }
      },
      nextTick: () => this.tick++,
    };

    return strategy.order(set, ctx);
  }
}
