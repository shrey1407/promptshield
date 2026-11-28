import { describe, expect, it } from 'vitest';
import type { NormalizedChatRequest, ProviderHealth } from '@promptshield/core';
import { InMemoryProviderRegistry, registerBuiltInProviders } from '@promptshield/providers';
import {
  InMemoryRoutingStrategyRegistry,
  registerBuiltInRoutingStrategies,
} from '../infrastructure/routing/routing-strategies';
import { InMemoryProviderHealthRepository } from '../infrastructure/health/provider-health-repositories';
import { RoutingService } from './routing.service';

function health(provider: string, latencyMs: number): ProviderHealth {
  return {
    id: provider,
    provider,
    status: 'healthy',
    latencyMs,
    successRate: 1,
    errorRate: 0,
    checkedAt: new Date(),
  };
}

async function build() {
  const registry = new InMemoryProviderRegistry();
  registerBuiltInProviders(registry);
  const strategies = new InMemoryRoutingStrategyRegistry();
  registerBuiltInRoutingStrategies(strategies);
  const healthRepo = new InMemoryProviderHealthRepository();
  await healthRepo.upsert(health('openai', 50));
  await healthRepo.upsert(health('groq', 10));
  return new RoutingService(strategies, registry, healthRepo, 'explicit');
}

const candidates = [
  { provider: 'openai', model: 'gpt-4o-mini' },
  { provider: 'groq', model: 'llama-3.1-8b-instant' },
];

describe('RoutingService', () => {
  it('returns a single candidate for an explicit request', async () => {
    const routing = await build();
    const req: NormalizedChatRequest = { provider: 'mock', model: 'mock-1', messages: [] };
    const c = await routing.candidates(req);
    expect(c).toHaveLength(1);
    expect(c[0]!.provider).toBe('mock');
  });

  it('orders by lowest latency for the fastest strategy', async () => {
    const routing = await build();
    const req: NormalizedChatRequest = {
      provider: 'openai',
      model: 'gpt-4o-mini',
      messages: [],
      routing: { strategy: 'fastest', candidates },
    };
    const c = await routing.candidates(req);
    expect(c[0]!.provider).toBe('groq'); // 10ms < 50ms
  });

  it('orders by lowest cost for the cheapest strategy', async () => {
    const routing = await build();
    const req: NormalizedChatRequest = {
      provider: 'openai',
      model: 'gpt-4o-mini',
      messages: [],
      routing: { strategy: 'cheapest', candidates },
    };
    const c = await routing.candidates(req);
    expect(c[0]!.provider).toBe('groq'); // groq llama cheaper than gpt-4o-mini
  });
});
