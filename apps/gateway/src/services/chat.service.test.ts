import { describe, expect, it, vi } from 'vitest';
import type {
  AdapterContext,
  Budget,
  Clock,
  DomainEvent,
  EventBus,
  EventName,
  Logger,
  ModelDescriptor,
  NormalizedChatRequest,
  NormalizedChatResponse,
  NormalizedChunk,
  ProviderAdapter,
  ProviderName,
  RequestCompletedPayload,
  RequestContext,
  RequestFailedPayload,
} from '@promptshield/core';
import {
  BudgetExceededError,
  BudgetUnenforceableError,
  ForbiddenError,
  ProviderError,
  ProviderUnavailableError,
} from '@promptshield/core';
import {
  BaseAdapter,
  InMemoryProviderRegistry,
  registerBuiltInProviders,
} from '@promptshield/providers';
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
  payload<P>(name: EventName): P | undefined {
    return this.events.find((e) => e.name === name)?.payload as P | undefined;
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

const DAY = '2026-11-28';
const fixedClock: Clock = { now: () => new Date(`${DAY}T12:00:00.000Z`) };
const SPEND_KEY = `budget:b1:${DAY}`;

function dailyBudget(limitMicros: number, onExceed: Budget['onExceed']): Budget {
  const now = new Date();
  return {
    id: 'b1',
    organizationId: 'org_dev',
    projectId: null,
    window: 'daily',
    limitMicros,
    currency: 'USD',
    onExceed,
    thresholds: [],
    createdAt: now,
    updatedAt: now,
  };
}

interface BuildOpts {
  security?: SecurityService;
  securityEnabled?: boolean;
  onViolation?: 'log' | 'redact' | 'block';
  setup?: (registry: InMemoryProviderRegistry) => void;
  semantic?: boolean;
  budget?: Budget;
  /** Inspect spend counters (budget windows are keyed off `fixedClock`). */
  spend?: InMemorySpendStore;
  logger?: Logger;
  credentials?: { resolve(provider: string): Promise<Record<string, string>> };
}

/** A provider that fails to stream before yielding any token (chat also fails). */
const failingAdapter: ProviderAdapter = {
  name: 'failing' as ProviderName,
  capabilities: { chat: true, stream: true, embeddings: false },
  async chat() {
    throw new ProviderUnavailableError('failing provider down');
  },
  // eslint-disable-next-line require-yield -- fails before its first token on purpose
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

/**
 * A scriptable provider that records calls and the signal each stream got. Prices 1µ per prompt
 * token and 100µ per completion token; countTokens always reports 10 prompt tokens.
 */
function scripted(name: string, stream?: (signal: AbortSignal) => AsyncGenerator<NormalizedChunk>) {
  const calls = { chat: 0, stream: 0, signals: [] as AbortSignal[] };
  const adapter: ProviderAdapter = {
    name,
    capabilities: { chat: true, stream: true, embeddings: false },
    async chat(req: NormalizedChatRequest): Promise<NormalizedChatResponse> {
      calls.chat += 1;
      return {
        message: { role: 'assistant', content: `[${name}] ${req.messages.at(-1)?.content}` },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        finishReason: 'stop',
      };
    },
    async *stream(_req: NormalizedChatRequest, ctx: AdapterContext) {
      calls.stream += 1;
      calls.signals.push(ctx.signal);
      if (stream) return yield* stream(ctx.signal);
      yield { delta: `[${name}] ok` };
      yield {
        delta: '',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      };
    },
    countTokens: () => ({
      promptTokens: 10,
      completionTokens: 0,
      totalTokens: 10,
      estimated: true,
    }),
    estimateCost: (u) => ({
      amountMicros: u.promptTokens + u.completionTokens * 100,
      currency: 'USD',
    }),
    hasPricing: () => true,
    listModels: () => [],
    healthCheck: async () => ({ status: 'healthy', latencyMs: 1, checkedAt: new Date() }),
  };
  return { adapter, calls };
}

/** Yields two tokens, then hangs until its signal aborts (like a real upstream mid-generation). */
async function* hangsAfterTwoTokens(signal: AbortSignal): AsyncGenerator<NormalizedChunk> {
  yield { delta: 'Hello ' };
  yield { delta: 'world' };
  await new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** A paid provider with exactly one priced model; any other model id falls back to $0 (unknown). */
class PaidAdapter extends BaseAdapter {
  readonly name = 'paid';
  invocations = 0;
  protected models: ModelDescriptor[] = [
    {
      id: 'priced',
      contextWindow: 8000,
      pricing: { inputPer1kMicros: 1000, outputPer1kMicros: 2000, currency: 'USD' },
    },
  ];
  protected async invoke(req: NormalizedChatRequest): Promise<NormalizedChatResponse> {
    this.invocations += 1;
    return {
      message: { role: 'assistant', content: `[paid:${req.model}] ok` },
      usage: { promptTokens: 100, completionTokens: 100, totalTokens: 200 },
      finishReason: 'stop',
    };
  }
}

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
    cacheSemantic: opts.semantic ?? false,
    cacheSemanticThreshold: 0.85,
    securityEnabled: opts.securityEnabled ?? false,
    securityOnViolation: opts.onViolation ?? 'redact',
    securityScanResponses: false,
    securityDetectors: [],
    securityInjectionLlm: false,
    securityPiiNer: false,
    securitySecretsScanner: false,
    securityFusion: false,
  });
  const budgets = new InMemoryBudgetRepository();
  if (opts.budget) void budgets.insert(opts.budget);
  const budget = new BudgetService(
    budgets,
    opts.spend ?? new InMemorySpendStore(),
    events,
    fixedClock,
  );
  const strategies = new InMemoryRoutingStrategyRegistry();
  registerBuiltInRoutingStrategies(strategies);
  const routing = new RoutingService(
    strategies,
    registry,
    new InMemoryProviderHealthRepository(),
    'explicit',
  );
  return new ChatService({
    registry,
    cache,
    events,
    logger: opts.logger ?? noopLogger,
    credentials: opts.credentials ?? { resolve: async () => ({}) },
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
        return {
          clean: false,
          decision: 'block',
          severity: 'high',
          categories: [{ category: 'prompt_injection', count: 1 }],
          sample: 'x',
          fusedScore: 0.9,
          topCategory: 'prompt_injection',
        };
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

async function drain(stream: AsyncIterable<NormalizedChunk>): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += chunk.delta;
  return text;
}

describe('ChatService', () => {
  it('resolves each provider credential once per request (multi-key rotation advances once)', async () => {
    const resolved: string[] = [];
    const credentials = { resolve: async (provider: string) => (resolved.push(provider), {}) };
    const svc = buildService(new CapturingBus(), { credentials });
    await svc.handle(makeCtx());
    const second = makeCtx();
    second.request.messages = [{ role: 'user', content: 'a different question (no cache hit)' }];
    await svc.handle(second);
    expect(resolved).toEqual(['mock', 'mock']); // one per request, not one per internal lookup
  });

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
    const svc = buildService(bus, {
      securityEnabled: true,
      onViolation: 'block',
      security: stubSecurity('block'),
    });

    await expect(svc.handle(makeCtx())).rejects.toThrow(/blocked by security policy/);
    expect(bus.names()).toContain('security.violation'); // recorded as a security event…
    expect(bus.names()).not.toContain('request.completed');
    expect(bus.names()).not.toContain('request.failed'); // …not in the request log
  });

  it('redacts request messages before they reach the provider', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, {
      securityEnabled: true,
      onViolation: 'redact',
      security: stubSecurity('redact'),
    });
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
    const svc = buildService(bus, {
      setup: (r) => r.register('failing' as ProviderName, () => failingAdapter),
    });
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

  it('blocks a streaming prompt at the ChatService scan too (a security event only, not request.failed)', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, {
      securityEnabled: true,
      onViolation: 'block',
      security: stubSecurity('block'),
    });
    const ctx = makeCtx();
    ctx.request.params = { stream: true };

    await expect(drain(svc.handleStream(ctx))).rejects.toThrow(/blocked by security policy/);
    expect(bus.names()).toContain('security.violation');
    expect(bus.names()).not.toContain('request.completed');
    expect(bus.names()).not.toContain('request.failed');
  });
});

describe('ChatService provider allowlist (every routing candidate)', () => {
  const restricted = (allowed: string[]) => {
    const ctx = makeCtx();
    ctx.principal.allowedProviders = allowed;
    return ctx;
  };

  it('403s when no candidate is allowed — and never calls the provider or logs a request', async () => {
    const bus = new CapturingBus();
    const openai = scripted('openai');
    const svc = buildService(bus, { setup: (r) => r.register('openai', () => openai.adapter) });
    const ctx = restricted(['mock']);
    ctx.request.routing = { candidates: [{ provider: 'openai', model: 'gpt-4o-mini' }] };

    await expect(svc.handle(ctx)).rejects.toThrow(ForbiddenError);
    expect(openai.calls.chat).toBe(0);
    expect(bus.names()).not.toContain('request.failed');
  });

  it('drops disallowed candidates from a mixed list and serves from the allowed one', async () => {
    const bus = new CapturingBus();
    const openai = scripted('openai');
    const svc = buildService(bus, { setup: (r) => r.register('openai', () => openai.adapter) });
    const ctx = restricted(['mock']);
    ctx.request.routing = {
      strategy: 'explicit',
      candidates: [
        { provider: 'openai', model: 'gpt-4o-mini' },
        { provider: 'mock', model: 'mock-1' },
      ],
    };

    const result = await svc.handle(ctx);
    expect(result.response.message.content).toContain('[mock:mock-1]');
    expect(ctx.request.provider).toBe('mock');
    expect(ctx.flags.degraded).toBe(false); // mock was the first remaining candidate, not a fallback
    expect(openai.calls.chat).toBe(0);
  });

  it('enforces the allowlist on the primary target (e.g. a workflow step) and on streams', async () => {
    const svc = buildService(new CapturingBus());
    const direct = restricted(['mock']);
    direct.request.provider = 'openai';
    await expect(svc.handle(direct)).rejects.toThrow(/not allowed to use provider 'openai'/);

    const streamed = restricted(['mock']);
    streamed.request.params = { stream: true };
    streamed.request.routing = { candidates: [{ provider: 'openai', model: 'gpt-4o-mini' }] };
    await expect(drain(svc.handleStream(streamed))).rejects.toThrow(ForbiddenError);
  });
});

describe('ChatService cache keys', () => {
  it('a request routed to another provider never gets the default provider’s cached reply', async () => {
    const bus = new CapturingBus();
    const openai = scripted('openai');
    const svc = buildService(bus, { setup: (r) => r.register('openai', () => openai.adapter) });

    await svc.handle(makeCtx()); // mock answers "hello" and is cached

    const routed = () => {
      const ctx = makeCtx();
      ctx.request.routing = { candidates: [{ provider: 'openai', model: 'gpt-4o-mini' }] };
      return ctx;
    };
    const first = await svc.handle(routed());
    expect(first.cacheHit).toBe(false);
    expect(first.response.message.content).toBe('[openai] hello');

    const again = routed();
    const second = await svc.handle(again);
    expect(second.cacheHit).toBe(true);
    expect(second.response.message.content).toBe('[openai] hello');
    expect(again.request.provider).toBe('openai'); // the hit is attributed to the provider that answered
    expect(openai.calls.chat).toBe(1);
  });

  it('semantic hits need the same model, params and system prompt — only the user turn may differ', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, { semantic: true });
    const ask = (system: string, question: string, model = 'mock-1') => {
      const ctx = makeCtx();
      ctx.request.model = model;
      ctx.request.messages = [
        { role: 'system', content: system },
        { role: 'user', content: question },
      ];
      return svc.handle(ctx);
    };

    expect((await ask('Answer in French.', 'what is the capital of France')).cacheHit).toBe(false);
    expect((await ask('Answer in French.', 'what is the capital of France?')).cacheHit).toBe(true); // paraphrase
    expect((await ask('Answer in English.', 'what is the capital of France?')).cacheHit).toBe(
      false,
    );
    expect(
      (await ask('Answer in French.', 'what is the capital of France?', 'mock-2')).cacheHit,
    ).toBe(false);
    expect(
      bus.events
        .filter((e) => e.name === 'cache.hit')
        .map((e) => (e.payload as { semantic: boolean }).semantic),
    ).toEqual([true]);
  });
});

describe('ChatService streaming bookkeeping', () => {
  const streamCtx = (provider = 'mock', model = 'mock-1') => {
    const ctx = makeCtx();
    ctx.request.provider = provider;
    ctx.request.model = model;
    ctx.request.params = { stream: true };
    return ctx;
  };

  it('emits request.failed and refunds when every candidate fails before the first token', async () => {
    const bus = new CapturingBus();
    const spend = new InMemorySpendStore();
    const svc = buildService(bus, {
      setup: (r) => r.register('failing' as ProviderName, () => failingAdapter),
      budget: dailyBudget(1_000_000_000, 'warn'),
      spend,
    });

    await expect(drain(svc.handleStream(streamCtx('failing', 'f1')))).rejects.toThrow(
      ProviderUnavailableError,
    );
    expect(bus.payload<RequestFailedPayload>('request.failed')?.error.code).toBe(
      'PROVIDER_UNAVAILABLE',
    );
    expect(bus.names()).not.toContain('request.completed');
    expect(await spend.get(SPEND_KEY)).toBe(0);
  });

  it('emits request.failed when the budget blocks a stream (like the non-stream path)', async () => {
    const bus = new CapturingBus();
    const svc = buildService(bus, {
      setup: (r) => r.register('slow', () => scripted('slow').adapter),
      budget: dailyBudget(1, 'block'),
    });
    await expect(drain(svc.handleStream(streamCtx('slow', 's1')))).rejects.toThrow(
      BudgetExceededError,
    );
    expect(bus.payload<RequestFailedPayload>('request.failed')?.error.code).toBe('BUDGET_EXCEEDED');
  });

  it('client disconnect aborts the upstream call and bills only what was generated', async () => {
    const bus = new CapturingBus();
    const spend = new InMemorySpendStore();
    const slow = scripted('slow', hangsAfterTwoTokens);
    const svc = buildService(bus, {
      setup: (r) => r.register('slow', () => slow.adapter),
      budget: dailyBudget(1_000_000_000, 'warn'),
      spend,
    });

    const client = new AbortController();
    let text = '';
    for await (const chunk of svc.handleStream(streamCtx('slow', 's1'), client.signal)) {
      text += chunk.delta;
      if (chunk.delta === 'world') setTimeout(() => client.abort(), 5); // disconnect mid-generation
    }

    expect(text).toBe('Hello world');
    expect(slow.calls.signals[0]!.aborted).toBe(true); // the upstream request was cancelled
    const completed = bus.payload<RequestCompletedPayload>('request.completed')!;
    expect(completed.status).toBe('cancelled');
    // 10 prompt tokens + ceil(11 chars / 4) = 3 completion tokens → 10µ + 300µ.
    expect(completed.usage).toMatchObject({ promptTokens: 10, completionTokens: 3 });
    expect(completed.cost.amountMicros).toBe(310);
    expect(await spend.get(SPEND_KEY)).toBe(310); // settled at the partial cost, not released or billed in full
    expect(bus.names()).not.toContain('request.failed');
  });

  it('a consumer that stops iterating is recorded as cancelled with its partial usage', async () => {
    const bus = new CapturingBus();
    const spend = new InMemorySpendStore();
    const slow = scripted('slow', hangsAfterTwoTokens);
    const svc = buildService(bus, {
      setup: (r) => r.register('slow', () => slow.adapter),
      budget: dailyBudget(1_000_000_000, 'warn'),
      spend,
    });

    for await (const _chunk of svc.handleStream(streamCtx('slow', 's1'))) break; // after 'Hello '

    const completed = bus.payload<RequestCompletedPayload>('request.completed')!;
    expect(completed.status).toBe('cancelled');
    expect(completed.cost.amountMicros).toBe(10 + 2 * 100); // 'Hello ' → 2 tokens
    expect(await spend.get(SPEND_KEY)).toBe(210);
  });

  it('a mid-stream provider failure counts the tokens already streamed', async () => {
    const bus = new CapturingBus();
    const spend = new InMemorySpendStore();
    const flaky = scripted('flaky', async function* () {
      yield { delta: 'partial ' };
      throw new ProviderError('flaky stream reset', 'flaky', true);
    });
    const svc = buildService(bus, {
      setup: (r) => r.register('flaky', () => flaky.adapter),
      budget: dailyBudget(1_000_000_000, 'warn'),
      spend,
    });

    const seen: string[] = [];
    const run = async () => {
      for await (const chunk of svc.handleStream(streamCtx('flaky', 'f1'))) seen.push(chunk.delta);
    };
    await expect(run()).rejects.toThrow(/flaky stream reset/);
    expect(seen).toEqual(['partial ']);
    expect(bus.payload<RequestFailedPayload>('request.failed')?.error.code).toBe('PROVIDER_ERROR');
    expect(await spend.get(SPEND_KEY)).toBe(210); // 10 + ceil(8/4) × 100 — generated, so it counts
  });
});

describe('ChatService unknown-model pricing', () => {
  const paidCtx = (model: string, correlationId = 'req_paid') => {
    const ctx = makeCtx();
    ctx.correlationId = correlationId;
    ctx.request.provider = 'paid';
    ctx.request.model = model;
    ctx.request.params = { temperature: 0.7 }; // uncached, so every call reaches the provider
    return ctx;
  };

  it('flags pricingUnknown on the usage event and warns once per provider/model', async () => {
    const bus = new CapturingBus();
    const logger = { ...noopLogger, warn: vi.fn() };
    const svc = buildService(bus, {
      setup: (r) => r.register('paid', () => new PaidAdapter()),
      logger,
    });

    await svc.handle(paidCtx('mystery', 'r1'));
    await svc.handle(paidCtx('mystery', 'r2'));
    await svc.handle(paidCtx('priced', 'r3'));

    const completed = bus.events
      .filter((e) => e.name === 'request.completed')
      .map((e) => e.payload as RequestCompletedPayload);
    expect(completed.map((p) => p.pricingUnknown)).toEqual([true, true, undefined]);
    expect(completed[0]!.cost.amountMicros).toBe(0);
    expect(completed[2]!.cost.amountMicros).toBe(100 + 200);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('fails closed under a blocking budget when any candidate is unpriced', async () => {
    const bus = new CapturingBus();
    const paid = new PaidAdapter();
    const svc = buildService(bus, {
      setup: (r) => r.register('paid', () => paid),
      budget: dailyBudget(1_000_000_000, 'block'),
    });

    await expect(svc.handle(paidCtx('mystery'))).rejects.toThrow(BudgetUnenforceableError);

    // A priced primary with an unpriced fallback could still end up unmetered.
    const routed = paidCtx('priced');
    routed.request.routing = {
      candidates: [
        { provider: 'paid', model: 'priced' },
        { provider: 'paid', model: 'mystery' },
      ],
    };
    await expect(svc.handle(routed)).rejects.toThrow(/no pricing configured for model 'mystery'/);
    expect(paid.invocations).toBe(0);
    expect(bus.payload<RequestFailedPayload>('request.failed')?.error.code).toBe(
      'BUDGET_UNENFORCEABLE',
    );

    await expect(svc.handle(paidCtx('priced'))).resolves.toBeDefined(); // priced models still work
  });
});
