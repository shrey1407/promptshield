/**
 * RoutingService — resolves a request to an ordered list of (provider, model) candidates using
 * the requested (or default) strategy, backed by live health latency and pricing. ChatService
 * tries candidates in order with fallback. See docs/15-development-plan.md (P5.1/P5.2).
 */
import {
  type NormalizedChatRequest,
  type ProviderHealthRepository,
  type ProviderRegistry,
  type RoutingCandidate,
  type RoutingContext,
  type RoutingStrategyName,
  type RoutingStrategyRegistry,
} from '@promptshield/core';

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
    const latency = new Map(
      snapshots.map((h) => [h.provider, h.status === 'down' ? Infinity : h.latencyMs]),
    );

    const ctx: RoutingContext = {
      latencyOf: (provider) => latency.get(provider) ?? Infinity,
      costOf: (provider, model) => {
        try {
          return this.registry
            .create(provider, {})
            .estimateCost({ promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 }, model)
            .amountMicros;
        } catch {
          return Number.POSITIVE_INFINITY;
        }
      },
      nextTick: () => this.tick++,
    };

    return strategy.order(set, ctx);
  }
}
