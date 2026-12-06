import { describe, expect, it, vi } from 'vitest';
import type { CredentialResolver, ProviderAdapter, ProviderHealth } from '@promptshield/core';
import { InMemoryProviderRegistry, MockAdapter } from '@promptshield/providers';
import { InMemoryScorecardRepository } from '../infrastructure/eval/scorecard-repositories';
import { InMemoryProviderHealthRepository } from '../infrastructure/health/provider-health-repositories';
import { EvalService } from './eval.service';

const snapshot = (provider: string, status: ProviderHealth['status']): ProviderHealth => ({
  id: provider,
  provider,
  status,
  latencyMs: 5,
  successRate: status === 'healthy' ? 1 : 0,
  errorRate: status === 'down' ? 1 : 0,
  checkedAt: new Date(),
});

async function setup(keys: Record<string, string> = {}) {
  // openai + ollama must never be called while skipped; vllm stands in as a healthy local server.
  const unreachable = vi.fn(async () => {
    throw new Error('should have been skipped');
  });
  const registry = new InMemoryProviderRegistry();
  registry.register('mock', () => new MockAdapter());
  registry.register('vllm', () => new MockAdapter());
  registry.register(
    'openai',
    () => ({ name: 'openai', chat: unreachable }) as unknown as ProviderAdapter,
  );
  registry.register(
    'ollama',
    () => ({ name: 'ollama', chat: unreachable }) as unknown as ProviderAdapter,
  );

  const health = new InMemoryProviderHealthRepository();
  await health.upsert(snapshot('ollama', 'down'));
  await health.upsert(snapshot('vllm', 'healthy'));

  const credentials: CredentialResolver = { resolve: async (p) => ({ apiKey: keys[p] }) };
  const scorecards = new InMemoryScorecardRepository();
  return {
    svc: new EvalService(registry, credentials, scorecards, health, 1_000),
    scorecards,
    unreachable,
  };
}

const TARGETS = [
  { provider: 'mock', model: 'mock-1' },
  { provider: 'openai', model: 'gpt-4o-mini' },
  { provider: 'ollama', model: 'llama3.2' },
  { provider: 'vllm', model: 'local-model' },
];

describe('EvalService — only benchmarks providers that can answer', () => {
  it('skips providers missing their API key and local servers last seen down', async () => {
    const { svc, scorecards, unreachable } = await setup();
    const cards = await svc.run('org_1', TARGETS);

    expect(cards.map((c) => c.provider)).toEqual(['mock', 'vllm']);
    expect(cards.every((c) => c.passRate === 1)).toBe(true);
    expect(unreachable).not.toHaveBeenCalled();
    expect((await scorecards.list('org_1', 10)).map((c) => c.provider).sort()).toEqual([
      'mock',
      'vllm',
    ]);
  });

  it('benchmarks a keyed provider once its key is configured', async () => {
    const { svc, unreachable } = await setup({ openai: 'sk-test' });
    const cards = await svc.run('org_1', [{ provider: 'openai', model: 'gpt-4o-mini' }]);
    expect(unreachable).toHaveBeenCalled();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ provider: 'openai', passRate: 0 }); // reachable-but-failing still scores
  });
});
