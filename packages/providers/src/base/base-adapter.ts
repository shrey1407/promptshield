/**
 * BaseAdapter — the template every provider extends. Owns the cross-cutting concerns
 * (circuit breaker, error mapping, token estimate, cost) so concrete adapters only
 * translate wire formats. See docs/07-provider-adapters.md and docs/11-design-patterns.md.
 */
import {
  type AdapterContext,
  type Cost,
  type HealthProbe,
  type ModelDescriptor,
  type ModelId,
  type ModelPricing,
  type NormalizedChatRequest,
  type NormalizedChatResponse,
  type ProviderCapabilities,
  type ProviderName,
  type TokenUsage,
  DomainError,
  ProviderError,
  ProviderTimeoutError,
  ProviderUnavailableError,
} from '@promptshield/core';

/** Rough token estimate (~4 chars/token). Fallback only; provider usage wins. */
export const estimateTokens = (text: string): number => Math.max(1, Math.ceil(text.length / 4));

/**
 * Whether an error says the provider itself is unhealthy: 5xx, timeouts, network failures. Caller
 * errors (any 4xx — a bogus model, bad params, or a 429, which has its own retry/backoff) never
 * count: the breaker is shared by every tenant, so one tenant's bad requests must not trip it.
 */
const isProviderFault = (err: unknown): boolean => {
  if (err instanceof ProviderTimeoutError || err instanceof ProviderUnavailableError) return true;
  if (err instanceof ProviderError)
    return err.status !== undefined ? err.status >= 500 : err.retryable;
  return false;
};

/** Minimal per-adapter circuit breaker. Opens after N provider faults, cools down, half-opens. */
class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  constructor(
    private readonly threshold = 5,
    private readonly cooldownMs = 10_000,
  ) {}

  isOpen(): boolean {
    return this.openedAt !== 0 && Date.now() - this.openedAt < this.cooldownMs;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.isOpen()) {
      throw new ProviderUnavailableError('provider circuit breaker is open');
    }
    try {
      const result = await fn();
      this.failures = 0;
      this.openedAt = 0;
      return result;
    } catch (err) {
      if (isProviderFault(err)) {
        this.failures += 1;
        if (this.failures >= this.threshold) this.openedAt = Date.now();
      }
      throw err;
    }
  }
}

export abstract class BaseAdapter {
  abstract readonly name: ProviderName;
  // Not readonly so configurable adapters (OpenAICompatibleAdapter) can set it in the ctor.
  capabilities: ProviderCapabilities = { chat: true, stream: false, embeddings: false };
  protected models: ModelDescriptor[] = [];

  private readonly breaker = new CircuitBreaker();

  /** Subclasses implement only the vendor call + mapping. */
  protected abstract invoke(
    req: NormalizedChatRequest,
    ctx: AdapterContext,
  ): Promise<NormalizedChatResponse>;

  listModels(): ModelDescriptor[] {
    return this.models;
  }

  countTokens(req: NormalizedChatRequest): TokenUsage {
    const promptTokens = req.messages.reduce((n, m) => n + estimateTokens(m.content), 0);
    return { promptTokens, completionTokens: 0, totalTokens: promptTokens, estimated: true };
  }

  estimateCost(usage: TokenUsage, model: ModelId): Cost {
    const p = this.pricingFor(model);
    const input = Math.round((usage.promptTokens / 1000) * p.inputPer1kMicros);
    const output = Math.round((usage.completionTokens / 1000) * p.outputPer1kMicros);
    return { amountMicros: input + output, currency: p.currency };
  }

  async chat(req: NormalizedChatRequest, ctx: AdapterContext): Promise<NormalizedChatResponse> {
    return this.breaker.run(async () => {
      try {
        return await this.invoke(req, ctx);
      } catch (err) {
        throw this.mapError(err);
      }
    });
  }

  isCircuitOpen(): boolean {
    return this.breaker.isOpen();
  }

  async healthCheck(_ctx: AdapterContext): Promise<HealthProbe> {
    if (this.breaker.isOpen()) {
      return {
        status: 'down',
        latencyMs: 0,
        checkedAt: new Date(),
        detail: 'circuit breaker open',
      };
    }
    return { status: 'healthy', latencyMs: 0, checkedAt: new Date() };
  }

  /** Best-effort pricing for an unknown model (not in the static catalog). Zero ⇒ cost is reported
   * as unknown rather than a wrong guess. Subclasses may override with a representative default. */
  protected fallbackPricing: ModelPricing = {
    inputPer1kMicros: 0,
    outputPer1kMicros: 0,
    currency: 'USD',
  };

  /** Free by nature (local servers, mock): every model costs $0, and that's a known price. */
  protected freeOfCharge = false;

  /**
   * Whether this model has a real price. Models missing from the catalog fall back to
   * `fallbackPricing`, and a paid provider's $0 catalog entry is a placeholder ("set from your
   * plan") — both are unknown, so callers can flag the $0 cost and refuse to enforce budgets on it.
   */
  hasPricing(model: ModelId): boolean {
    if (this.freeOfCharge) return true;
    const p = this.models.find((x) => x.id === model)?.pricing;
    return p !== undefined && (p.inputPer1kMicros > 0 || p.outputPer1kMicros > 0);
  }

  protected pricingFor(model: ModelId): ModelPricing {
    const m = this.models.find((x) => x.id === model);
    if (m) return m.pricing;
    // Not in the static catalog (e.g. a live-discovered OpenRouter model). Do NOT hard-reject — the
    // provider validates the model on the actual call and is the source of truth. Fall back to
    // best-effort pricing so cost estimation degrades to approximate instead of failing the request.
    return this.fallbackPricing;
  }

  /** POST JSON with the caller's AbortSignal (timeout / client-abort). */
  protected async postJson(
    url: string,
    headers: Record<string, string>,
    body: unknown,
    ctx: AdapterContext,
  ): Promise<unknown> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctx.signal,
    });
    if (!res.ok) throw await this.httpError(res);
    return res.json();
  }

  /** Open a streaming POST; caller consumes via sseLines(). */
  protected async postStream(
    url: string,
    headers: Record<string, string>,
    body: unknown,
    ctx: AdapterContext,
  ): Promise<Response> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctx.signal,
    });
    if (!res.ok) throw await this.httpError(res);
    if (!res.body) throw new ProviderError(`${this.name} returned no stream body`, this.name);
    return res;
  }

  /** Non-2xx → ProviderError carrying the status (retryable on 429/5xx; only 5xx trips the breaker). */
  private async httpError(res: Response): Promise<ProviderError> {
    const text = await res.text().catch(() => '');
    return new ProviderError(
      `${this.name} responded ${res.status}: ${text.slice(0, 300)}`,
      this.name,
      res.status === 429 || res.status >= 500,
      res.status,
    );
  }

  /** Yield the payload after each SSE `data:` line (works for OpenAI/Anthropic/Gemini SSE). */
  protected async *sseLines(res: Response): AsyncGenerator<string> {
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let drained = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trimEnd();
          buffer = buffer.slice(idx + 1);
          if (line.startsWith('data:')) yield line.slice(5).trim();
        }
      }
      drained = true;
      const rest = buffer.trim();
      if (rest.startsWith('data:')) yield rest.slice(5).trim();
    } finally {
      // Stopped early (consumer returned, or an error): cancel the body so the upstream request —
      // and the generation it's billing for — ends too, instead of just dropping our reference.
      if (!drained) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  /** Throw a provider-reported in-stream error (an SSE error event after a 200) as a ProviderError. */
  protected streamError(
    detail: { type?: string; code?: unknown; message?: string } | undefined,
    retryable: boolean,
  ): never {
    const label = detail?.type ?? (detail?.code != null ? String(detail.code) : 'error');
    throw new ProviderError(
      `${this.name} stream error (${label}): ${(detail?.message ?? 'unknown error').slice(0, 300)}`,
      this.name,
      retryable,
    );
  }

  protected mapError(err: unknown): DomainError {
    if (err instanceof DomainError) return err;
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      return new ProviderTimeoutError(`${this.name} request timed out`);
    }
    const message = err instanceof Error ? err.message : String(err);
    return new ProviderError(`${this.name} request failed: ${message}`, this.name, true);
  }
}
