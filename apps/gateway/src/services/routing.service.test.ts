import { describe, expect, it } from 'vitest';
import type { NormalizedChatRequest, ProviderHealth } from '@promptshield/core';
import { InMemoryProviderRegistry, registerBuiltInProviders } from '@promptshield/providers';
import {
  InMemoryRoutingStrategyRegistry,
  registerBuiltInRoutingStrategies,
} from '../infrastructure/routing/routing-strategies';
import { InMemoryProviderHealthRepository } from '../infrastructure/health/provider-health-repositories';
import { RoutingService } from './routing.service';

function health(provider: string, latencyMs: number, status: string = 'healthy'): ProviderHealth {
  return {
    id: provider,
    provider,
    // Cast: also exercises statuses outside today's union (e.g. a future 'unconfigured').
    status: status as ProviderHealth['status'],
    latencyMs,
    successRate: 1,
    errorRate: 0,
    checkedAt: new Date(),
  };
}

async function build(snapshots: ProviderHealth[] = [health('openai', 50), health('groq', 10)]) {
  const registry = new InMemoryProviderRegistry();
  registerBuiltInProviders(registry);
  const strategies = new InMemoryRoutingStrategyRegistry();
  registerBuiltInRoutingStrategies(strategies);
  const healthRepo = new InMemoryProviderHealthRepository();
  for (const h of snapshots) await healthRepo.upsert(h);
  return new RoutingService(strategies, registry, healthRepo, 'explicit');
}

const order = async (
  routing: RoutingService,
  strategy: 'cheapest' | 'fastest',
  candidates: Array<{ provider: string; model: string }>,
) =>
  (
    await routing.candidates({
      provider: candidates[0]!.provider,
      model: candidates[0]!.model,
      messages: [],
      routing: { strategy, candidates },
    })
  ).map((c) => `${c.provider}/${c.model}`);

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

  it('ranks models with unknown pricing last for cheapest — a $0 fallback is not "cheap"', async () => {
    const routing = await build();
    expect(
      await order(routing, 'cheapest', [
        { provider: 'openrouter', model: 'some/live-model' }, // not in the catalog
        { provider: 'gmi', model: 'openai/gpt-4o' }, // catalog placeholder priced $0
        { provider: 'openai', model: 'gpt-4o' },
        { provider: 'groq', model: 'llama-3.1-8b-instant' },
      ]),
    ).toEqual([
      'groq/llama-3.1-8b-instant',
      'openai/gpt-4o',
      'openrouter/some/live-model',
      'gmi/openai/gpt-4o',
    ]);
  });

  it('still ranks genuinely free local models first for cheapest', async () => {
    const routing = await build();
    expect(
      await order(routing, 'cheapest', [
        { provider: 'openai', model: 'gpt-4o-mini' },
        { provider: 'ollama', model: 'my-finetune' },
      ]),
    ).toEqual(['ollama/my-finetune', 'openai/gpt-4o-mini']);
  });

  it('fastest: measured latency first, then no data (0 or no snapshot), then unavailable', async () => {
    const routing = await build([
      health('openai', 50),
      health('anthropic', 0), // healthCheck without a real probe reports 0 — no data, not instant
      health('groq', 400, 'degraded'),
      health('deepseek', 5, 'down'),
      health('gemini', 1, 'unconfigured'),
    ]);
    expect(
      await order(routing, 'fastest', [
        { provider: 'deepseek', model: 'deepseek-flash' },
        { provider: 'gemini', model: 'gemini-3.8-flash' },
        { provider: 'anthropic', model: 'claude-haiku-5-5' },
        { provider: 'together', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' }, // no snapshot
        { provider: 'groq', model: 'llama-3.1-8b-instant' },
        { provider: 'openai', model: 'gpt-4o-mini' },
      ]),
    ).toEqual([
      'openai/gpt-4o-mini',
      'groq/llama-3.1-8b-instant',
      'anthropic/claude-haiku-5-5',
      'together/meta-llama/Llama-3.3-70B-Instruct-Turbo',
      'deepseek/deepseek-flash',
      'gemini/gemini-3.8-flash',
    ]);
  });
});
