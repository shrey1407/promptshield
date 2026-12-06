/**
 * Google Gemini adapter (Generative Language API). Distinct schema — `contents`/`parts`,
 * a separate systemInstruction, and roles user/model — so it gets a dedicated mapper.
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

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  /** Set (with no candidates) when the prompt itself was blocked. */
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
  /** A mid-stream failure arrives as an error payload after the 200. */
  error?: { code?: number; status?: string; message?: string };
}

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const usd = (i: number, o: number) => ({
  inputPer1kMicros: i,
  outputPer1kMicros: o,
  currency: 'USD',
});

export class GeminiAdapter extends BaseAdapter {
  readonly name = 'gemini';
  capabilities = { chat: true, stream: true, embeddings: false };
  // Curated defaults (ids checked against Google's model list, list prices per 1K tokens, 2026-12).
  protected models: ModelDescriptor[] = [
    { id: 'gemini-3.8-flash', contextWindow: 1_048_576, pricing: usd(825, 4_125) },
    { id: 'gemini-4-hydrogen', contextWindow: 1_048_576, pricing: usd(1_500, 7_500) },
    { id: 'gemini-4-argon', contextWindow: 1_048_576, pricing: usd(4_000, 20_000) },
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
      `${baseUrl}/models/${req.model}:generateContent`,
      { 'x-goog-api-key': apiKey },
      this.body(req),
      ctx,
    )) as GeminiResponse;

    const candidate = data.candidates?.[0];
    const content = (candidate?.content?.parts ?? []).map((p) => p.text ?? '').join('');
    return {
      message: { role: 'assistant', content },
      usage: this.usage(data.usageMetadata, req, content),
      finishReason: mapFinish(candidate?.finishReason),
      raw: data,
    };
  }

  async *stream(req: NormalizedChatRequest, ctx: AdapterContext): AsyncGenerator<NormalizedChunk> {
    const { apiKey, baseUrl } = this.creds(ctx);
    const res = await this.postStream(
      `${baseUrl}/models/${req.model}:streamGenerateContent?alt=sse`,
      { 'x-goog-api-key': apiKey },
      this.body(req),
      ctx,
    );

    let content = '';
    let usageMeta: GeminiResponse['usageMetadata'];
    let finish: FinishReason | undefined;
    for await (const payload of this.sseLines(res)) {
      let json: GeminiResponse;
      try {
        json = JSON.parse(payload) as GeminiResponse;
      } catch {
        continue;
      }
      if (json.error) {
        const { status, code, message } = json.error;
        this.streamError({ type: status, code, message }, (code ?? 500) >= 500);
      }
      if (json.usageMetadata) usageMeta = json.usageMetadata;
      if (json.promptFeedback?.blockReason) finish = 'content_filter';
      const candidate = json.candidates?.[0];
      if (candidate?.finishReason) finish = mapFinish(candidate.finishReason);
      const delta = (candidate?.content?.parts ?? []).map((p) => p.text ?? '').join('');
      if (delta) {
        content += delta;
        yield { delta };
      }
    }
    yield { delta: '', finishReason: finish ?? 'stop', usage: this.usage(usageMeta, req, content) };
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
    if (!apiKey) throw new ProviderError('missing Gemini API key', this.name);
    return { apiKey, baseUrl: ctx.credential.baseUrl ?? this.config.baseUrl ?? DEFAULT_BASE_URL };
  }

  private body(req: NormalizedChatRequest): Record<string, unknown> {
    const systemText = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    const contents = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
    return {
      contents,
      systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
      generationConfig: {
        temperature: req.params?.temperature,
        maxOutputTokens: req.params?.maxTokens,
        topP: req.params?.topP,
        stopSequences: req.params?.stop,
      },
    };
  }

  private usage(
    meta: GeminiResponse['usageMetadata'],
    req: NormalizedChatRequest,
    content: string,
  ): TokenUsage {
    if (meta?.promptTokenCount != null && meta.candidatesTokenCount != null) {
      return {
        promptTokens: meta.promptTokenCount,
        completionTokens: meta.candidatesTokenCount,
        totalTokens: meta.totalTokenCount ?? meta.promptTokenCount + meta.candidatesTokenCount,
      };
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
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'length';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
      return 'content_filter';
    default:
      return 'stop';
  }
};
