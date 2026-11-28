import { describe, expect, it } from 'vitest';
import type {
  DomainEvent,
  EventBus,
  EventName,
  Logger,
  ProviderAdapter,
  ProviderName,
  RequestContext,
} from '@promptshield/core';
import { ProviderUnavailableError } from '@promptshield/core';
import { InMemoryProviderRegistry, registerBuiltInProviders } from '@promptshield/providers';
import { InMemoryCacheStore } from '../infrastructure/memory/in-memory-cache';
import { InMemoryCacheEntryRepository } from '../infrastructure/analytics/in-memory-cache-entry-repository';
import { InMemoryPolicyRepository } from '../infrastructure/policy/in-memory-policy-repository';
import { InMemoryBudgetRepository } from '../infrastructure/budget/budget-repositories';
import { InMemorySpendStore } from '../infrastructure/budget/spend-store';
import {
  InMemoryRoutingStrategyRegistry,
  registerBuiltInRoutingStrategies,
} from '../infrastructure/routing/routing-strategies';
import { InMemoryProviderHealthRepository } from '../infrastructure/health/provider-health-repositories';
import { InMemorySemanticCache } from '../infrastructure/cache/semantic-cache';
import { InMemoryDetectorRegistry } from '../infrastructure/security/detectors';
import { ChatService } from './chat.service';
import { PolicyService } from './policy.service';
import { SecurityService } from './security.service';
import { BudgetService } from './budget.service';
import { RoutingService } from './routing.service';
import { PromptOptimizer } from './prompt-optimizer';

const noopLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return noopLogger;
  },
};

class CapturingBus implements EventBus {
  events: DomainEvent[] = [];
  async publish(event: DomainEvent): Promise<void> {
    this.events.push(event);
  }
  subscribe(_name: EventName, _handler: unknown): void {}
  names(): string[] {
    return this.events.map((e) => e.name);
  }
}

function makeCtx(): RequestContext {
  return {
    correlationId: 'req_test',
    receivedAt: Date.now(),
    principal: {
      organizationId: 'org_dev',
      projectId: 'proj_dev',
      apiKeyId: 'key_dev',
      userId: 'user_dev',
      role: 'owner',
      scopes: ['chat'],
      allowedProviders: null,
    },
    request: {
      provider: 'mock',
      model: 'mock-1',
      messages: [{ role: 'user', content: 'hello' }],
      params: { temperature: 0 },
    },
    flags: {},
  };
}

interface BuildOpts {
  security?: SecurityService;
  securityEnabled?: boolean;
  onViolation?: 'log' | 'redact' | 'block';
  setup?: (registry: InMemoryProviderRegistry) => void;
}

/** A provider that fails to stream before yielding any token (chat also fails). */
const failingAdapter: ProviderAdapter = {
  name: 'failing' as ProviderName,
  capabilities: { chat: true, stream: true, embeddings: false },
  async chat() {
    throw new ProviderUnavailableError('failing provider down');
  },
  async *stream() {
    throw new ProviderUnavailableError('failing provider down');
  },
  countTokens: () => ({ promptTokens: 1, completionTokens: 0, totalTokens: 1 }),
  estimateCost: () => ({ amountMicros: 0, currency: 'USD' }),
  listModels: () => [],
  async healthCheck() {
    return { healthy: false, latencyMs: 0 } as never;
  },
};

function buildService(events: EventBus, opts: BuildOpts = {}) {
  const registry = new InMemoryProviderRegistry();
  registerBuiltInProviders(registry);
  opts.setup?.(registry);
  const cache = new InMemoryCacheStore();
  const policy = new PolicyService(new InMemoryPolicyRepository(), cache, {
    requestsPerMin: 100,
    cacheEnabled: true,
    cacheTtlSeconds: 60,
    cacheScope: 'project',
    cacheSemantic: false,
    cacheSemanticThreshold: 0.95,
    securityEnabled: opts.securityEnabled ?? false,
    securityOnViolation: opts.onViolation ?? 'redact',
    securityScanResponses: false,
    securityDetectors: [],
    securityInjectionLlm: false,
    securityPiiNer: false,
    securitySecretsScanner: false,
    securityFusion: false,
  });
  const budget = new BudgetService(new InMemoryBudgetRepository(), new InMemorySpendStore(), events);
  const strategies = new InMemoryRoutingStrategyRegistry();
  registerBuiltInRoutingStrategies(strategies);
  const routing = new RoutingService(strategies, registry, new InMemoryProviderHealthRepository(), 'explicit');
  return new ChatService({
    registry,
    cache,
    events,
    logger: noopLogger,
    credentials: { resolve: async () => ({}) },
    policy,
    security: opts.security ?? new SecurityService(new InMemoryDetectorRegistry()),
    budget,
    routing,
    semantic: new InMemorySemanticCache(),
    optimizer: new PromptOptimizer(),
    cacheEntries: new InMemoryCacheEntryRepository(),
    timeoutMs: 5000,
    retryMax: 1,
  });
}

/** A SecurityService stub returning a fixed decision (bypasses detectors — tests the ChatService wiring). */
const stubSecurity = (decision: 'block' | 'redact'): SecurityService =>
  ({
    async scan(texts: string[]) {
      if (decision === 'block') {
        return { clean: false, decision: 'block', severity: 'high', categories: [{ category: 'prompt_injection', count: 1 }], sample: 'x', fusedScore: 0.9, topCategory: 'prompt_injection' };
      }
      return {
        clean: false,
        decision: 'redact',
        severity: 'medium',
        categories: [{ category: 'email', count: 1 }],
        redactedTexts: texts.map(() => '[REDACTED:email]'),
        sample: '[REDACTED:email]',
        fusedScore: 0.55,
        topCategory: 'email',
      };
    },
  }) as unknown as SecurityService;

describe('ChatService', () => {
  it('routes to the provider and returns a normalized response with usage + cost', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus);
    const result = await svc.handle(makeCtx());

    expect(result.cacheHit).toBe(false);
    expect(result.response.message.content).toContain('hello');
    expect(result.usage.totalTokens).toBeGreaterThan(0);
    expect(result.cost.currency).toBe('USD');
    expect(bus.names()).toContain('request.completed');
  });

  it('serves the second identical deterministic request from cache', async () => {
    const bus = new CapturingBus();
    // Share cache across both calls by using the same service instance.
    const svc = buildService(bus);

    const first = await svc.handle(makeCtx());
    const second = await svc.handle(makeCtx());

    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(true);
    expect(second.cost.amountMicros).toBe(0);
    expect(bus.names()).toContain('cache.hit');
  });

  it('does not cache non-deterministic (temperature > 0) requests', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus);

    const ctx1 = makeCtx();
    ctx1.request.params = { temperature: 0.9 };
    const ctx2 = makeCtx();
    ctx2.correlationId = 'req_test2';
    ctx2.request.params = { temperature: 0.9 };

    const first = await svc.handle(ctx1);
    const second = await svc.handle(ctx2);

    expect(first.cacheHit).toBe(false);
    expect(second.cacheHit).toBe(false);
  });

  it('streams chunks and settles usage + emits completed on close', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus);
    const ctx = makeCtx();
    ctx.request.params = { stream: true };

    let text = '';
    let finalUsage: { totalTokens: number } | undefined;
    for await (const chunk of svc.handleStream(ctx)) {
      text += chunk.delta;
      if (chunk.usage) finalUsage = chunk.usage;
    }

    expect(text).toContain('hello');
    expect(finalUsage?.totalTokens).toBeGreaterThan(0);
    expect(bus.names()).toContain('request.completed');
  });

  // ── Request scanning at the ChatService choke point (closes the template/workflow bypass) ──
  it('blocks a prompt at the ChatService scan and keeps it out of the request log', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, { securityEnabled: true, onViolation: 'block', security: stubSecurity('block') });

    await expect(svc.handle(makeCtx())).rejects.toThrow(/blocked by security policy/);
    expect(bus.names()).toContain('security.violation'); // recorded as a security event…
    expect(bus.names()).not.toContain('request.completed');
    expect(bus.names()).not.toContain('request.failed'); // …not in the request log
  });

  it('redacts request messages before they reach the provider', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, { securityEnabled: true, onViolation: 'redact', security: stubSecurity('redact') });
    const ctx = makeCtx();
    ctx.request.messages = [{ role: 'user', content: 'mail me at alice@example.com' }];

    const result = await svc.handle(ctx);
    // The mock provider echoes the prompt it received → proves the send happened on redacted text.
    expect(result.response.message.content).toContain('[REDACTED:email]');
    expect(result.response.message.content).not.toContain('alice@example.com');
    expect(bus.names()).toContain('security.violation');
    expect(bus.names()).toContain('request.completed');
  });

  it('streaming falls back to the next candidate when the first fails before any token', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, { setup: (r) => r.register('failing' as ProviderName, () => failingAdapter) });
    const ctx = makeCtx();
    ctx.request.params = { stream: true };
    ctx.request.routing = {
      strategy: 'explicit',
      candidates: [
        { provider: 'failing' as ProviderName, model: 'f1' },
        { provider: 'mock' as ProviderName, model: 'mock-1' },
      ],
    };

    let text = '';
    for await (const chunk of svc.handleStream(ctx)) text += chunk.delta;

    expect(text).toContain('hello'); // fell back to the healthy mock provider
    expect(ctx.request.provider).toBe('mock');
    expect(ctx.flags.degraded).toBe(true);
    expect(bus.names()).toContain('request.completed');
    expect(bus.names()).not.toContain('request.failed');
  });

  it('blocks a streaming prompt at the ChatService scan too', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, { securityEnabled: true, onViolation: 'block', security: stubSecurity('block') });
    const ctx = makeCtx();
    ctx.request.params = { stream: true };

    await expect(async () => {
      for await (const _chunk of svc.handleStream(ctx)) void _chunk;
    }).rejects.toThrow(/blocked by security policy/);
    expect(bus.names()).toContain('security.violation');
    expect(bus.names()).not.toContain('request.completed');
  });
});
