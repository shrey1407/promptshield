import { describe, expect, it, vi } from 'vitest';
import type {
  CredentialResolver,
  DomainEvent,
  EventBus,
  HealthProbe,
  Logger,
  ProviderAdapter,
} from '@promptshield/core';
import { InMemoryProviderRegistry, MockAdapter } from '@promptshield/providers';
import { InMemoryProviderHealthRepository } from '../infrastructure/health/provider-health-repositories';
import { HealthService } from '../services/health.service';
import { isAnnouncedChange, probeProviders } from './monitor';

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

/** A provider whose health probe we control — and can assert was never made. */
function stubProvider(name: string, status: HealthProbe['status']) {
  const healthCheck = vi.fn(async (): Promise<HealthProbe> => ({
    status,
    latencyMs: 12,
    checkedAt: new Date(),
  }));
  return { adapter: { name, healthCheck } as unknown as ProviderAdapter, healthCheck };
}

/** mock (keyless), openai (needs a key), ollama (keyless local server, currently down). */
function setup(keys: Record<string, string> = {}) {
  const openai = stubProvider('openai', 'healthy');
  const ollama = stubProvider('ollama', 'down');
  const registry = new InMemoryProviderRegistry();
  registry.register('mock', () => new MockAdapter());
  registry.register('openai', () => openai.adapter);
  registry.register('ollama', () => ollama.adapter);
  const credentials: CredentialResolver = { resolve: async (p) => ({ apiKey: keys[p] }) };
  const published: DomainEvent[] = [];
  const events: EventBus = {
    publish: async (e) => void published.push(e),
    subscribe: () => undefined,
  };
  const healthRepo = new InMemoryProviderHealthRepository();
  const deps = { registry, credentials, healthRepo, events, logger: silent, timeoutMs: 1_000 };
  return { deps, openai, ollama, published, healthRepo, registry };
}

describe('monitor — unconfigured providers', () => {
  it('records a provider that needs a key and has none as unconfigured, without probing it', async () => {
    const { deps, openai, healthRepo } = setup();
    await probeProviders(deps);
    expect(openai.healthCheck).not.toHaveBeenCalled();
    expect(await healthRepo.getByProvider('openai')).toMatchObject({
      status: 'unconfigured',
      detail: 'no API key configured',
    });
  });

  it('probes keyed providers and keyless ones (mock, local servers) as before', async () => {
    const { deps, openai, ollama, healthRepo } = setup({ openai: 'sk-test' });
    await probeProviders(deps);
    expect(openai.healthCheck).toHaveBeenCalledOnce();
    expect(ollama.healthCheck).toHaveBeenCalledOnce();
    expect((await healthRepo.getByProvider('openai'))?.status).toBe('healthy');
    expect((await healthRepo.getByProvider('ollama'))?.status).toBe('down');
    expect((await healthRepo.getByProvider('mock'))?.status).toBe('healthy');
  });

  it('announces real status flips, but not transitions into or out of unconfigured', async () => {
    const keys: Record<string, string> = {};
    const { deps, openai, published } = setup(keys);
    const openaiChanges = () =>
      published
        .filter((e) => e.name === 'provider.health.changed')
        .map((e) => e.payload as { provider: string; from: string; to: string })
        .filter((p) => p.provider === 'openai');

    await probeProviders(deps); // unknown → unconfigured
    keys.openai = 'sk-test';
    await probeProviders(deps); // unconfigured → healthy
    openai.healthCheck.mockResolvedValue({
      status: 'down',
      latencyMs: 0,
      checkedAt: new Date(),
      detail: 'HTTP 503',
    });
    await probeProviders(deps); // healthy → down
    delete keys.openai;
    await probeProviders(deps); // down → unconfigured

    expect(openaiChanges()).toEqual([
      { provider: 'openai', from: 'healthy', to: 'down', detail: 'HTTP 503' },
    ]);
  });

  it('keeps a local server quiet until it has been seen up, then alerts when it goes down', async () => {
    const { deps, ollama, published } = setup();
    const ollamaChanges = () =>
      published
        .filter((e) => e.name === 'provider.health.changed')
        .map((e) => e.payload as { provider: string; from: string; to: string })
        .filter((p) => p.provider === 'ollama')
        .map((p) => `${p.from}→${p.to}`);

    await probeProviders(deps); // never started: unknown → down
    await probeProviders(deps); // still down
    expect(ollamaChanges()).toEqual([]);

    ollama.healthCheck.mockResolvedValue({
      status: 'healthy',
      latencyMs: 8,
      checkedAt: new Date(),
    });
    await probeProviders(deps); // someone started it
    ollama.healthCheck.mockResolvedValue({
      status: 'down',
      latencyMs: 0,
      checkedAt: new Date(),
      detail: 'fetch failed',
    });
    await probeProviders(deps); // and now it crashed — a real outage
    expect(ollamaChanges()).toEqual(['down→healthy', 'healthy→down']);
  });

  it('surfaces the unconfigured status through the health API view', async () => {
    const { deps, healthRepo, registry } = setup();
    await probeProviders(deps);
    const view = await new HealthService(healthRepo, registry).comparison();
    expect(view.find((v) => v.provider === 'openai')?.status).toBe('unconfigured');
    expect(view.find((v) => v.provider === 'mock')?.status).toBe('healthy');
  });
});

describe('isAnnouncedChange', () => {
  it.each([
    // keyed providers: any real flip is news, including a first probe that finds it down
    ['openai', undefined, 'down', true],
    ['openai', 'healthy', 'degraded', true],
    ['openai', 'down', 'healthy', true],
    ['openai', 'healthy', 'healthy', false],
    // gaining or losing a key is configuration, not an incident…
    ['openai', undefined, 'unconfigured', false],
    ['openai', 'down', 'unconfigured', false],
    ['openai', 'unconfigured', 'healthy', false],
    // …but a newly configured provider that comes up broken (bad key, outage) is
    ['openai', 'unconfigured', 'down', true],
    ['openai', 'unconfigured', 'degraded', true],
    // keyless local servers: 'down' is news only after they were seen up
    ['ollama', undefined, 'down', false],
    ['vllm', 'unconfigured', 'down', false],
    ['ollama', 'healthy', 'down', true],
    ['vllm', 'degraded', 'down', true],
    ['ollama', undefined, 'degraded', true],
    ['ollama', 'down', 'healthy', true],
  ] as const)('%s: %s → %s announced: %s', (provider, from, to, expected) => {
    expect(isAnnouncedChange(provider, from, to)).toBe(expected);
  });
});
