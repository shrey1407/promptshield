/**
 * OpenAICompatibleAdapter — one configurable engine for every OpenAI-compatible HTTP API
 * (OpenAI, DeepSeek, Groq, Fireworks, Together, OpenRouter, vLLM, Ollama's /v1). New
 * providers of this family are just a config entry in catalog.ts. See
 * docs/07-provider-adapters.md.
 */
import {
  type AdapterContext,
  type BillingInfo,
  type FinishReason,
  type HealthProbe,
  type ModelDescriptor,
  type NormalizedChatRequest,
  type NormalizedChatResponse,
  type NormalizedChunk,
  type NormalizedEmbeddingRequest,
  type NormalizedEmbeddingResponse,
  type ProviderCapabilities,
  type ProviderName,
  type ProviderRuntimeConfig,
  type TokenUsage,
  ProviderError,
} from '@promptshield/core';
import { BaseAdapter, estimateTokens } from './base-adapter';

interface OpenAIChatResponse {
  choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

interface OpenAIStreamChunk {
  choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  /** Some compatible providers (e.g. OpenRouter) report a mid-stream failure as an error payload. */
  error?: { code?: unknown; type?: string; message?: string };
}

interface OpenAIEmbeddingResponse {
  data?: Array<{ index: number; embedding: number[] }>;
  usage?: { prompt_tokens?: number };
}

/** Per-provider billing endpoint: a GET (Bearer-authed) + a parser to balance micro-units. */
export interface BillingSpec {
  url: string;
  extract: (data: unknown) => { balanceMicros: number; currency: string } | null;
}

export interface OpenAICompatibleConfig {
  name: ProviderName;
  defaultBaseUrl: string;
  models: ModelDescriptor[];
  capabilities?: ProviderCapabilities;
  /** 'none' for local servers (vLLM/Ollama) that need no auth header. */
  authScheme?: 'bearer' | 'none';
  runtime?: ProviderRuntimeConfig;
  /** Optional balance/credits endpoint (only some providers expose one). */
  billing?: BillingSpec;
}

export class OpenAICompatibleAdapter extends BaseAdapter {
  readonly name: ProviderName;

  constructor(private readonly cfg: OpenAICompatibleConfig) {
    super();
    this.name = cfg.name;
    this.capabilities = cfg.capabilities ?? { chat: true, stream: true, embeddings: false };
    this.models = cfg.models;
    // Keyless local servers (vLLM/Ollama) run your own hardware: any model is $0 by definition.
    this.freeOfCharge = cfg.authScheme === 'none';
  }

  protected async invoke(
    req: NormalizedChatRequest,
    ctx: AdapterContext,
  ): Promise<NormalizedChatResponse> {
    const { apiKey, baseUrl } = this.creds(ctx);
    const data = (await this.postJson(
      `${baseUrl}/chat/completions`,
      this.authHeaders(apiKey),
      this.chatBody(req, false),
      ctx,
    )) as OpenAIChatResponse;

    const choice = data.choices?.[0];
    const content = choice?.message?.content ?? '';
    return {
      message: { role: 'assistant', content },
      usage: this.usage(data.usage, req, content),
      finishReason: mapFinish(choice?.finish_reason),
      raw: data,
    };
  }

  async *stream(req: NormalizedChatRequest, ctx: AdapterContext): AsyncGenerator<NormalizedChunk> {
    const { apiKey, baseUrl } = this.creds(ctx);
    const res = await this.postStream(
      `${baseUrl}/chat/completions`,
      this.authHeaders(apiKey),
      this.chatBody(req, true),
      ctx,
    );

    let content = '';
    let finalUsage: TokenUsage | undefined;
    let finish: FinishReason | undefined;
    for await (const payload of this.sseLines(res)) {
      if (payload === '[DONE]') break;
      let json: OpenAIStreamChunk;
      try {
        json = JSON.parse(payload) as OpenAIStreamChunk;
      } catch {
        continue;
      }
      if (json.error) this.streamError(json.error, true);
      if (json.usage?.prompt_tokens != null && json.usage.completion_tokens != null) {
        finalUsage = {
          promptTokens: json.usage.prompt_tokens,
          completionTokens: json.usage.completion_tokens,
          totalTokens:
            json.usage.total_tokens ?? json.usage.prompt_tokens + json.usage.completion_tokens,
        };
      }
      const choice = json.choices?.[0];
      if (choice?.finish_reason) finish = mapFinish(choice.finish_reason);
      const delta = choice?.delta?.content ?? '';
      if (delta) {
        content += delta;
        yield { delta };
      }
    }
    // Terminal chunk carries the real finish reason (a `length` truncation must not read as `stop`)
    // and the resolved usage (docs/16-edge-cases.md §streaming).
    yield {
      delta: '',
      finishReason: finish ?? 'stop',
      usage: finalUsage ?? this.reconstruct(req, content),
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
    const { apiKey, baseUrl } = this.creds(ctx);
    if (this.cfg.authScheme !== 'none' && !apiKey) {
      return { status: 'down', latencyMs: 0, checkedAt: new Date(), detail: 'missing credential' };
    }
    const start = Date.now();
    try {
      const res = await fetch(`${baseUrl}/models`, {
        headers: this.authHeaders(apiKey),
        signal: ctx.signal,
      });
      const latencyMs = Date.now() - start;
      if (res.ok) {
        return {
          status: latencyMs > 2000 ? 'degraded' : 'healthy',
          latencyMs,
          checkedAt: new Date(),
        };
      }
      return {
        status: res.status >= 500 ? 'down' : 'degraded',
        latencyMs,
        checkedAt: new Date(),
        detail: `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        checkedAt: new Date(),
        detail: err instanceof Error ? err.message : 'unreachable',
      };
    }
  }

  async getBilling(ctx: AdapterContext): Promise<BillingInfo> {
    const spec = this.cfg.billing;
    if (!spec) return { provider: this.name, available: false, detail: 'billing API not exposed' };
    const { apiKey } = this.creds(ctx);
    if (this.cfg.authScheme !== 'none' && !apiKey) {
      return { provider: this.name, available: false, detail: 'missing credential' };
    }
    try {
      const res = await fetch(spec.url, { headers: this.authHeaders(apiKey), signal: ctx.signal });
      if (!res.ok) return { provider: this.name, available: false, detail: `HTTP ${res.status}` };
      const parsed = spec.extract(await res.json());
      if (!parsed)
        return { provider: this.name, available: false, detail: 'no balance in response' };
      return {
        provider: this.name,
        available: true,
        balanceMicros: parsed.balanceMicros,
        currency: parsed.currency,
      };
    } catch (err) {
      return {
        provider: this.name,
        available: false,
        detail: err instanceof Error ? err.message : 'error',
      };
    }
  }

  async embeddings(
    req: NormalizedEmbeddingRequest,
    ctx: AdapterContext,
  ): Promise<NormalizedEmbeddingResponse> {
    if (!this.capabilities.embeddings) {
      throw new ProviderError(`${this.name} does not support embeddings`, this.name);
    }
    const { apiKey, baseUrl } = this.creds(ctx);
    const data = (await this.postJson(
      `${baseUrl}/embeddings`,
      this.authHeaders(apiKey),
      { model: req.model, input: req.input },
      ctx,
    )) as OpenAIEmbeddingResponse;

    const embeddings = (data.data ?? [])
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((d) => d.embedding);
    const promptTokens =
      data.usage?.prompt_tokens ?? req.input.reduce((n, s) => n + estimateTokens(s), 0);
    return {
      model: req.model,
      embeddings,
      usage: { promptTokens, completionTokens: 0, totalTokens: promptTokens },
      raw: data,
    };
  }

  private creds(ctx: AdapterContext): { apiKey?: string; baseUrl: string } {
    return {
      apiKey: ctx.credential.apiKey ?? this.cfg.runtime?.apiKey,
      baseUrl: ctx.credential.baseUrl ?? this.cfg.runtime?.baseUrl ?? this.cfg.defaultBaseUrl,
    };
  }

  private authHeaders(apiKey?: string): Record<string, string> {
    if (this.cfg.authScheme === 'none') return {};
    if (!apiKey) throw new ProviderError(`missing ${this.name} API key`, this.name);
    return { authorization: `Bearer ${apiKey}` };
  }

  private chatBody(req: NormalizedChatRequest, stream: boolean): Record<string, unknown> {
    return {
      model: req.model,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content, name: m.name })),
      temperature: req.params?.temperature,
      max_tokens: req.params?.maxTokens,
      top_p: req.params?.topP,
      stop: req.params?.stop,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    };
  }

  private usage(
    u: OpenAIChatResponse['usage'],
    req: NormalizedChatRequest,
    content: string,
  ): TokenUsage {
    if (u?.prompt_tokens != null && u.completion_tokens != null) {
      return {
        promptTokens: u.prompt_tokens,
        completionTokens: u.completion_tokens,
        totalTokens: u.total_tokens ?? u.prompt_tokens + u.completion_tokens,
      };
    }
    return this.reconstruct(req, content);
  }

  private reconstruct(req: NormalizedChatRequest, content: string): TokenUsage {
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

export const mapFinish = (reason: string | undefined): FinishReason => {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_calls':
    case 'function_call':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    case 'error':
      return 'error';
    default:
      return 'stop';
  }
};
