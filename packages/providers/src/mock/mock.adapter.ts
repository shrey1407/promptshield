/**
 * Mock provider — deterministic, no network, no credentials. Lets the gateway run
 * and be demoed end-to-end with zero infrastructure. Not for production use.
 */
import {
  type AdapterContext,
  type BillingInfo,
  type ModelDescriptor,
  type NormalizedChatRequest,
  type NormalizedChatResponse,
  type NormalizedChunk,
  type TokenUsage,
} from '@promptshield/core';
import { BaseAdapter, estimateTokens } from '../base/base-adapter';

export class MockAdapter extends BaseAdapter {
  readonly name = 'mock';
  capabilities = { chat: true, stream: true, embeddings: false };
  protected freeOfCharge = true; // every mock model id is free — a known price, not a missing one
  protected models: ModelDescriptor[] = [
    {
      id: 'mock-1',
      contextWindow: 8192,
      pricing: { inputPer1kMicros: 0, outputPer1kMicros: 0, currency: 'USD' },
    },
  ];

  protected async invoke(
    req: NormalizedChatRequest,
    _ctx: AdapterContext,
  ): Promise<NormalizedChatResponse> {
    const content = this.reply(req);
    return {
      message: { role: 'assistant', content },
      usage: this.usage(req, content),
      finishReason: 'stop',
    };
  }

  async *stream(req: NormalizedChatRequest, _ctx: AdapterContext): AsyncGenerator<NormalizedChunk> {
    const content = this.reply(req);
    const words = content.split(' ');
    let streamed = '';
    for (const [i, word] of words.entries()) {
      const delta = i === 0 ? word : ` ${word}`;
      streamed += delta;
      yield { delta };
    }
    yield { delta: '', finishReason: 'stop', usage: this.usage(req, streamed) };
  }

  async getBilling(_ctx: AdapterContext): Promise<BillingInfo> {
    return { provider: this.name, available: true, balanceMicros: 1_000_000_000, currency: 'USD' };
  }

  private reply(req: NormalizedChatRequest): string {
    const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
    return `[mock:${req.model}] echo: ${lastUser?.content ?? '(no user message)'}`;
  }

  private usage(req: NormalizedChatRequest, content: string): TokenUsage {
    const promptTokens = req.messages.reduce((n, m) => n + estimateTokens(m.content), 0);
    const completionTokens = estimateTokens(content);
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
  }
}
