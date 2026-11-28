import { describe, expect, it } from 'vitest';
import type {
  AdapterContext,
  ModelDescriptor,
  NormalizedChatRequest,
  NormalizedChatResponse,
} from '@promptshield/core';
import { BaseAdapter } from './base-adapter';

/** Minimal adapter with a non-zero catalog price and a distinct fallback, to prove which is used. */
class TestAdapter extends BaseAdapter {
  readonly name = 'test';
  protected models: ModelDescriptor[] = [
    { id: 'known', contextWindow: 1000, pricing: { inputPer1kMicros: 2000, outputPer1kMicros: 4000, currency: 'USD' } },
  ];
  protected fallbackPricing = { inputPer1kMicros: 100, outputPer1kMicros: 200, currency: 'USD' };
  protected async invoke(_req: NormalizedChatRequest, _ctx: AdapterContext): Promise<NormalizedChatResponse> {
    return { message: { role: 'assistant', content: '' }, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, finishReason: 'stop' };
  }
}

const usage = { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 };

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
});
