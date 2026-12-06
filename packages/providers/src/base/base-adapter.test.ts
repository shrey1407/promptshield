import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdapterContext,
  ModelDescriptor,
  NormalizedChatRequest,
  NormalizedChatResponse,
} from '@promptshield/core';
import { ProviderError, ProviderUnavailableError } from '@promptshield/core';
import { BaseAdapter } from './base-adapter';
import { OpenAICompatibleAdapter } from './openai-compatible.adapter';
import { MockAdapter } from '../mock/mock.adapter';

/** Minimal adapter with a non-zero catalog price and a distinct fallback, to prove which is used. */
class TestAdapter extends BaseAdapter {
  readonly name = 'test';
  protected models: ModelDescriptor[] = [
    {
      id: 'known',
      contextWindow: 1000,
      pricing: { inputPer1kMicros: 2000, outputPer1kMicros: 4000, currency: 'USD' },
    },
    {
      id: 'placeholder',
      contextWindow: 1000,
      pricing: { inputPer1kMicros: 0, outputPer1kMicros: 0, currency: 'USD' },
    },
  ];
  protected fallbackPricing = { inputPer1kMicros: 100, outputPer1kMicros: 200, currency: 'USD' };
  protected async invoke(
    _req: NormalizedChatRequest,
    ctx: AdapterContext,
  ): Promise<NormalizedChatResponse> {
    await this.postJson('https://provider.test/v1/chat', {}, {}, ctx);
    return {
      message: { role: 'assistant', content: '' },
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      finishReason: 'stop',
    };
  }
}

const usage = { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 };
const req: NormalizedChatRequest = {
  provider: 'test',
  model: 'known',
  messages: [{ role: 'user', content: 'hi' }],
};
const ctx = (): AdapterContext => ({
  credential: {},
  signal: new AbortController().signal,
  correlationId: 't',
});

describe('BaseAdapter pricing', () => {
  it('prices a catalog model from its own pricing', () => {
    expect(new TestAdapter().estimateCost(usage, 'known').amountMicros).toBe(2000 + 4000);
  });

  it('does NOT throw on a model absent from the static catalog — falls back (was a hard "unknown model" error)', () => {
    const a = new TestAdapter();
    // Regression: live-discovered models (e.g. OpenRouter's ~367) aren't in the static catalog, and
    // must not fail cost estimation — the provider validates the model on the real call.
    expect(() => a.estimateCost(usage, 'openrouter/some-live-model')).not.toThrow();
    expect(a.estimateCost(usage, 'openrouter/some-live-model').amountMicros).toBe(100 + 200);
  });

  it('reports whether a model has a real price', () => {
    const a = new TestAdapter();
    expect(a.hasPricing('known')).toBe(true);
    expect(a.hasPricing('openrouter/some-live-model')).toBe(false); // fallback pricing
    expect(a.hasPricing('placeholder')).toBe(false); // a paid provider's $0 catalog entry
  });

  it('treats every model of a free-by-nature provider (local server, mock) as priced', () => {
    const ollama = new OpenAICompatibleAdapter({
      name: 'ollama',
      defaultBaseUrl: 'http://localhost:11434/v1',
      authScheme: 'none',
      models: [],
    });
    expect(ollama.hasPricing('any-local-model')).toBe(true);
    expect(new MockAdapter().hasPricing('mock-anything')).toBe(true);
  });
});

describe('BaseAdapter circuit breaker', () => {
  afterEach(() => vi.unstubAllGlobals());

  const respondWith = (status: number) => {
    const fetchMock = vi.fn(async () => new Response('{"error":"x"}', { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('never opens on caller errors (4xx, including 429) — they are not the provider failing', async () => {
    for (const status of [400, 404, 422, 429]) {
      const a = new TestAdapter();
      respondWith(status);
      for (let i = 0; i < 8; i += 1)
        await expect(a.chat(req, ctx())).rejects.toThrow(ProviderError);
      expect(a.isCircuitOpen()).toBe(false);
    }
  });

  it('opens after repeated 5xx and then fails fast without calling the provider', async () => {
    const a = new TestAdapter();
    const fetchMock = respondWith(503);
    for (let i = 0; i < 5; i += 1) await expect(a.chat(req, ctx())).rejects.toThrow(ProviderError);
    expect(a.isCircuitOpen()).toBe(true);

    await expect(a.chat(req, ctx())).rejects.toThrow(ProviderUnavailableError);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('counts network failures as provider faults', async () => {
    const a = new TestAdapter();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('fetch failed'))),
    );
    for (let i = 0; i < 5; i += 1) await expect(a.chat(req, ctx())).rejects.toThrow(/fetch failed/);
    expect(a.isCircuitOpen()).toBe(true);
  });

  it('carries the upstream status on ProviderError', async () => {
    respondWith(404);
    await expect(new TestAdapter().chat(req, ctx())).rejects.toMatchObject({
      status: 404,
      retryable: false,
    });
  });
});
