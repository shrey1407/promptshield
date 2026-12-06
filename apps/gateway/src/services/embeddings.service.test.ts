import { describe, expect, it, vi } from 'vitest';
import type {
  AuthPrincipal,
  Budget,
  DomainEvent,
  EventBus,
  Logger,
  ModelDescriptor,
  NormalizedChatResponse,
  NormalizedEmbeddingRequest,
  NormalizedEmbeddingResponse,
  RequestCompletedPayload,
  RequestFailedPayload,
} from '@promptshield/core';
import { BudgetExceededError, BudgetUnenforceableError, ProviderError } from '@promptshield/core';
import { BaseAdapter, InMemoryProviderRegistry } from '@promptshield/providers';
import { InMemoryBudgetRepository } from '../infrastructure/budget/budget-repositories';
import { InMemorySpendStore } from '../infrastructure/budget/spend-store';
import { BudgetService } from './budget.service';
import { EmbeddingsService } from './embeddings.service';

const DAY = '2026-11-28';
const clock = { now: () => new Date(`${DAY}T12:00:00.000Z`) };

/** Embeddings-only adapter: one priced model, reports 2000 prompt tokens per call. */
class FakeEmbedder extends BaseAdapter {
  readonly name = 'embedder';
  capabilities = { chat: false, stream: false, embeddings: true };
  protected models: ModelDescriptor[] = [
    {
      id: 'emb-priced',
      contextWindow: 8000,
      pricing: { inputPer1kMicros: 1000, outputPer1kMicros: 0, currency: 'USD' },
    },
  ];
  calls = 0;
  fail = false;
  protected async invoke(): Promise<NormalizedChatResponse> {
    throw new Error('chat is not supported');
  }
  async embeddings(req: NormalizedEmbeddingRequest): Promise<NormalizedEmbeddingResponse> {
    this.calls += 1;
    if (this.fail) throw new ProviderError('embedder responded 503', this.name, true, 503);
    const usage = { promptTokens: 2000, completionTokens: 0, totalTokens: 2000 };
    return { model: req.model, embeddings: req.input.map(() => [0.1, 0.2]), usage };
  }
}

const principal: AuthPrincipal = {
  organizationId: 'org',
  projectId: 'proj',
  apiKeyId: 'key',
  userId: 'user',
  role: 'owner',
  scopes: ['embeddings'],
  allowedProviders: null,
};

function budget(limitMicros: number, onExceed: Budget['onExceed']): Budget {
  const now = new Date();
  return {
    id: 'b1',
    organizationId: 'org',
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

async function build(b?: Budget) {
  const events: DomainEvent[] = [];
  const bus: EventBus = { publish: async (e) => void events.push(e), subscribe: () => undefined };
  const adapter = new FakeEmbedder();
  const registry = new InMemoryProviderRegistry();
  registry.register('embedder', () => adapter);
  const repo = new InMemoryBudgetRepository();
  if (b) await repo.insert(b);
  const spend = new InMemorySpendStore();
  const logger = {
    debug() {},
    info() {},
    warn: vi.fn(),
    error() {},
    child: () => logger,
  } as unknown as Logger;
  const svc = new EmbeddingsService({
    registry,
    credentials: { resolve: async () => ({}) },
    events: bus,
    budget: new BudgetService(repo, spend, bus, clock),
    logger,
    timeoutMs: 5000,
    clock,
  });
  const embed = (model = 'emb-priced') =>
    svc.embed(
      principal,
      { provider: 'embedder', model, input: ['hello world'] },
      'c1',
      clock.now().getTime(),
    );
  const spent = () => spend.get(`budget:b1:${DAY}`);
  const payloadOf = <P>(name: string) =>
    events.find((e) => e.name === name)?.payload as P | undefined;
  return { adapter, embed, spent, events, logger, payloadOf };
}

describe('EmbeddingsService budgets', () => {
  it('reserves, then settles the counter at the real cost', async () => {
    const { embed, spent } = await build(budget(1_000_000, 'warn'));
    const r = await embed();
    expect(r.cost.amountMicros).toBe(2000); // 2000 tokens × 1000 µ/1K
    expect(await spent()).toBe(2000); // not the ~3µ estimate
  });

  it('refunds the reservation when the provider call fails', async () => {
    const { adapter, embed, spent, payloadOf } = await build(budget(1_000_000, 'warn'));
    adapter.fail = true;
    await expect(embed()).rejects.toThrow(ProviderError);
    expect(await spent()).toBe(0);
    expect(payloadOf<RequestFailedPayload>('request.failed')?.error.code).toBe('PROVIDER_ERROR');
  });

  it('blocks over a hard cap without calling the provider', async () => {
    const { adapter, embed, payloadOf } = await build(budget(1, 'block'));
    await expect(embed()).rejects.toThrow(BudgetExceededError);
    expect(adapter.calls).toBe(0);
    expect(payloadOf<RequestFailedPayload>('request.failed')?.error.code).toBe('BUDGET_EXCEEDED');
  });

  it('fails closed for an unpriced model under a blocking budget', async () => {
    const { adapter, embed } = await build(budget(1_000_000, 'block'));
    await expect(embed('emb-unpriced')).rejects.toThrow(BudgetUnenforceableError);
    expect(adapter.calls).toBe(0);
  });

  it('flags pricingUnknown on the usage event and warns once per provider/model', async () => {
    const { embed, events, logger } = await build();
    await embed('emb-unpriced');
    await embed('emb-unpriced');
    const completed = events
      .filter((e) => e.name === 'request.completed')
      .map((e) => e.payload as RequestCompletedPayload);
    expect(completed.map((p) => p.pricingUnknown)).toEqual([true, true]);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    await embed('emb-priced');
    expect((events.at(-1)!.payload as RequestCompletedPayload).pricingUnknown).toBeUndefined();
  });
});
