/**
 * Anthropic adapter (Messages API). Distinct wire format from OpenAI — system is a
 * top-level field, content comes back as blocks, and streaming uses typed SSE events.
 */
import {
  type AdapterContext,
  type FinishReason,
  type HealthProbe,
  type ModelDescriptor,
  type NormalizedChatRequest,
  type NormalizedChatResponse,
  type NormalizedChunk,
  type ProviderRuntimeConfig,
  type TokenUsage,
  ProviderError,
} from '@promptshield/core';
import { BaseAdapter, estimateTokens } from '../base/base-adapter';

interface AnthropicResponse {
  content?: Array<{ type?: string; text?: string }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

interface AnthropicStreamEvent {
  type?: string;
  message?: { usage?: { input_tokens?: number } };
  /** content_block_delta → text; message_delta → stop_reason. */
  delta?: { type?: string; text?: string; stop_reason?: string | null };
  usage?: { output_tokens?: number };
  /** `event: error` (e.g. overloaded_error) can arrive mid-stream after a 200. */
  error?: { type?: string; message?: string };
}

/** In-stream error types that mean the provider (not the request) failed. */
const RETRYABLE_STREAM_ERRORS = new Set(['overloaded_error', 'api_error', 'rate_limit_error']);

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 1024;

export class AnthropicAdapter extends BaseAdapter {
  readonly name = 'anthropic';
  capabilities = { chat: true, stream: true, embeddings: false };
  // Curated defaults (ids checked against Anthropic's model list, list prices per 1K tokens, 2026-12).
  protected models: ModelDescriptor[] = [
    {
      id: 'claude-sonnet-5-5',
      contextWindow: 1_000_000,
      pricing: { inputPer1kMicros: 2_000, outputPer1kMicros: 10_000, currency: 'USD' },
    },
    {
      id: 'claude-haiku-5-5',
      contextWindow: 1_000_000,
      pricing: { inputPer1kMicros: 100, outputPer1kMicros: 500, currency: 'USD' },
    },
    {
      id: 'claude-opus-5-5',
      contextWindow: 1_000_000,
      pricing: { inputPer1kMicros: 4_000, outputPer1kMicros: 20_000, currency: 'USD' },
    },
  ];

  constructor(private readonly config: ProviderRuntimeConfig = {}) {
    super();
  }

  protected async invoke(
    req: NormalizedChatRequest,
    ctx: AdapterContext,
  ): Promise<NormalizedChatResponse> {
    const { apiKey, baseUrl } = this.creds(ctx);
    const data = (await this.postJson(
      `${baseUrl}/v1/messages`,
      this.headers(apiKey),
      this.body(req, false),
      ctx,
    )) as AnthropicResponse;

    const content = (data.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
    return {
      message: { role: 'assistant', content },
      usage: this.usage(data.usage?.input_tokens, data.usage?.output_tokens, req, content),
      finishReason: mapFinish(data.stop_reason),
      raw: data,
    };
  }

  async *stream(req: NormalizedChatRequest, ctx: AdapterContext): AsyncGenerator<NormalizedChunk> {
    const { apiKey, baseUrl } = this.creds(ctx);
    const res = await this.postStream(
      `${baseUrl}/v1/messages`,
      this.headers(apiKey),
      this.body(req, true),
      ctx,
    );

    let content = '';
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let finish: FinishReason | undefined;
    for await (const payload of this.sseLines(res)) {
      let evt: AnthropicStreamEvent;
      try {
        evt = JSON.parse(payload) as AnthropicStreamEvent;
      } catch {
        continue;
      }
      if (evt.type === 'error') {
        // Never record a truncated answer as a success.
        this.streamError(evt.error, RETRYABLE_STREAM_ERRORS.has(evt.error?.type ?? ''));
      } else if (evt.type === 'message_start') {
        inputTokens = evt.message?.usage?.input_tokens ?? inputTokens;
      } else if (evt.type === 'content_block_delta' && evt.delta?.type === 'text_delta') {
        const delta = evt.delta.text ?? '';
        if (delta) {
          content += delta;
          yield { delta };
        }
      } else if (evt.type === 'message_delta') {
        outputTokens = evt.usage?.output_tokens ?? outputTokens;
        if (evt.delta?.stop_reason) finish = mapFinish(evt.delta.stop_reason);
      }
    }
    yield {
      delta: '',
      finishReason: finish ?? 'stop',
      usage: this.usage(inputTokens, outputTokens, req, content),
    };
  }

  async healthCheck(ctx: AdapterContext): Promise<HealthProbe> {
    if (this.isCircuitOpen()) {
      return {
        status: 'down',
        latencyMs: 0,
        checkedAt: new Date(),
        detail: 'circuit breaker open',
      };
    }
    const apiKey = ctx.credential.apiKey ?? this.config.apiKey;
    if (!apiKey)
      return { status: 'down', latencyMs: 0, checkedAt: new Date(), detail: 'missing credential' };
    return { status: 'healthy', latencyMs: 0, checkedAt: new Date() };
  }

  private creds(ctx: AdapterContext): { apiKey: string; baseUrl: string } {
    const apiKey = ctx.credential.apiKey ?? this.config.apiKey;
    if (!apiKey) throw new ProviderError('missing Anthropic API key', this.name);
    return { apiKey, baseUrl: ctx.credential.baseUrl ?? this.config.baseUrl ?? DEFAULT_BASE_URL };
  }

  private headers(apiKey: string): Record<string, string> {
    return { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION };
  }

  private body(req: NormalizedChatRequest, stream: boolean): Record<string, unknown> {
    const system = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    const messages = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
    return {
      model: req.model,
      system: system || undefined,
      messages,
      max_tokens: req.params?.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: req.params?.temperature,
      top_p: req.params?.topP,
      stop_sequences: req.params?.stop,
      stream,
    };
  }

  private usage(
    input: number | undefined,
    output: number | undefined,
    req: NormalizedChatRequest,
    content: string,
  ): TokenUsage {
    if (input != null && output != null) {
      return { promptTokens: input, completionTokens: output, totalTokens: input + output };
    }
    const promptTokens = req.messages.reduce((n, m) => n + estimateTokens(m.content), 0);
    const completionTokens = estimateTokens(content);
    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      estimated: true,
    };
  }
}

const mapFinish = (reason: string | undefined): FinishReason => {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'refusal':
      return 'content_filter';
    default:
      return 'stop';
  }
};
