/**
 * ChatService — orchestrates one chat request end-to-end (docs/04-request-lifecycle.md).
 * Exact cache → semantic cache → routing (ordered candidates) → provider call with retry +
 * cross-provider fallback → normalize → cost → cache store → emit events. Budget is reserved
 * once and settled/released around the whole attempt. Provider- and DB-agnostic.
 */
import {
  type CacheEntryRepository,
  type CacheStore,
  type Clock,
  type Cost,
  type CredentialResolver,
  type EffectivePolicy,
  type EventBus,
  type Logger,
  type NormalizedChatRequest,
  type NormalizedChatResponse,
  type NormalizedChunk,
  type ProviderAdapter,
  type RequestContext,
  type RequestCompletedPayload,
  type RequestFailedPayload,
  type SecurityAction,
  type SecurityViolationPayload,
  type SemanticCache,
  type TokenUsage,
  isDomainError,
  makeEvent,
  BudgetExceededError,
  ProviderError,
  ProviderTimeoutError,
  ProviderUnavailableError,
  SecurityBlockedError,
  systemClock,
  zeroCost,
} from '@promptshield/core';
import type { PolicyService } from './policy.service';
import type { SecurityService } from './security.service';
import type { BudgetService } from './budget.service';
import type { RoutingService } from './routing.service';
import type { PromptOptimizer } from './prompt-optimizer';
import { cacheKey, isCacheable } from './cache-key';

export interface ChatResult {
  response: NormalizedChatResponse;
  cacheHit: boolean;
  usage: TokenUsage;
  cost: Cost;
  latencyMs: number;
}

export interface ChatServiceDeps {
  registry: import('@promptshield/core').ProviderRegistry;
  cache: CacheStore;
  events: EventBus;
  logger: Logger;
  credentials: CredentialResolver;
  policy: PolicyService;
  security: SecurityService;
  budget: BudgetService;
  routing: RoutingService;
  semantic: SemanticCache;
  optimizer: PromptOptimizer;
  cacheEntries: CacheEntryRepository;
  timeoutMs: number;
  retryMax: number;
  /** Completion cap applied when the request omits max_tokens (0 = pass through). Stops providers
   * from reserving the model's full max output and rejecting on insufficient credit. */
  defaultMaxTokens?: number;
  logPrompts?: boolean;
  logPromptsMaxChars?: number;
  /** Whether to attach a redacted sample to security.violation events (SECURITY_STORE_SAMPLE). */
  securityStoreSample?: boolean;
  clock?: Clock;
}

const isRetryable = (err: unknown): boolean =>
  err instanceof ProviderTimeoutError ||
  err instanceof ProviderUnavailableError ||
  (err instanceof ProviderError && err.retryable);

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class ChatService {
  private readonly clock: Clock;

  constructor(private readonly deps: ChatServiceDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** Apply a default completion cap so providers don't reserve the model's full max output. */
  private applyDefaults(req: NormalizedChatRequest): void {
    const def = this.deps.defaultMaxTokens;
    if (def && def > 0 && !req.params?.maxTokens) {
      req.params = { ...req.params, maxTokens: def };
    }
  }

  async handle(ctx: RequestContext): Promise<ChatResult> {
    const { cache, events, semantic } = this.deps;
    const req = ctx.request;
    this.applyDefaults(req);

    // Phase 6: optional deterministic prompt optimization (before cache key + send).
    if (req.params?.optimize) {
      const opt = this.deps.optimizer.optimize(req.messages);
      req.messages = opt.messages;
      req.metadata = { ...req.metadata, optimize_tokens_saved: opt.tokensSaved };
    }

    const policy = ctx.policy ?? (await this.deps.policy.resolve(ctx.principal));

    // Security scan of the FINAL request messages — the authoritative choke point. Runs here (not
    // only in the HTTP middleware) so template-rendered and workflow-threaded prompts, whose content
    // is assembled after the middleware, are also scanned. A block throws before the emitFailed try
    // below, so blocked requests stay out of the request log (recorded as security events instead).
    // Redaction happens before the cache key so the cached copy is the masked one.
    await this.scanRequestMessages(ctx, policy);

    const cacheable = policy.cache.enabled && isCacheable(req);
    const key = cacheKey(policy.cache.scope, ctx.principal, req);
    const semScope = `${policy.cache.scope}:${ctx.principal.organizationId}:${ctx.principal.projectId}`;
    const promptText = req.messages.map((m) => `${m.role}:${m.content}`).join('\n');

    try {
      if (cacheable) {
        const exact = await cache.get(key);
        if (exact) return await this.serveFromCache(ctx, key, exact, false);
        await events.publish(
          makeEvent('cache.miss', ctx.principal.organizationId, { keyHash: key }, this.now(), ctx.correlationId),
        );
        if (policy.cache.semantic) {
          const sem = await semantic.lookup(semScope, promptText, policy.cache.semanticThreshold);
          if (sem) return await this.serveFromCache(ctx, key, sem, true);
        }
      }

      // ── Route → try candidates with retry + fallback ──
      const candidates = await this.deps.routing.candidates(req);
      const firstCred = await this.deps.credentials.resolve(candidates[0]!.provider);
      const firstAdapter = this.deps.registry.create(candidates[0]!.provider, firstCred);
      const estimateMicros = this.estimateMicros(firstAdapter, {
        ...req,
        provider: candidates[0]!.provider,
        model: candidates[0]!.model,
      });
      const decision = await this.deps.budget.reserve(ctx.principal, estimateMicros);
      if (decision.blocked) {
        throw new BudgetExceededError(
          `${decision.budget?.window ?? ''} budget exceeded for this ${decision.budget?.projectId ? 'project' : 'organization'}`,
        );
      }

      let settled = false;
      try {
        let response: NormalizedChatResponse | undefined;
        let cost: Cost | undefined;
        let lastErr: unknown;
        for (let i = 0; i < candidates.length; i += 1) {
          const cand = candidates[i]!;
          const reqC: NormalizedChatRequest = { ...req, provider: cand.provider, model: cand.model };
          try {
            const cred = await this.deps.credentials.resolve(cand.provider);
            const adapter = this.deps.registry.create(cand.provider, cred);
            response = await this.callWithRetry(adapter, reqC, cred, ctx.correlationId);
            cost = adapter.estimateCost(response.usage, cand.model);
            ctx.request.provider = cand.provider;
            ctx.request.model = cand.model;
            ctx.flags.degraded = i > 0;
            break;
          } catch (err) {
            lastErr = err;
            this.deps.logger.warn({ err, provider: cand.provider }, 'candidate failed; trying fallback');
          }
        }

        if (!response || !cost) {
          // Throw here; the `catch` below refunds the reservation exactly once (settled is false).
          throw lastErr ?? new ProviderUnavailableError('all routing candidates failed');
        }

        await this.deps.budget.settle(ctx.principal, estimateMicros, cost.amountMicros);
        settled = true;
        ctx.usage = response.usage;
        ctx.cost = cost;

        // Optional response scanning — catch secrets/PII the model echoed back. Runs BEFORE cache
        // store so the cached copy is the redacted one. (Non-streaming path only.)
        if (policy.security.enabled && policy.security.scanResponses) {
          const scan = await this.deps.security.scan(
            [response.message.content],
            policy.security,
            ctx.principal.organizationId,
          );
          if (scan.decision === 'block') {
            throw new SecurityBlockedError(
              `response blocked by security policy (detected: ${scan.categories.map((c) => c.category).join(', ')})`,
            );
          }
          if (scan.redactedTexts?.[0] != null) response.message.content = scan.redactedTexts[0];
        }

        const latencyMs = this.elapsed(ctx);

        if (cacheable) {
          const serialized = JSON.stringify(response);
          await cache.set(key, serialized, policy.cache.ttlSeconds);
          if (policy.cache.semantic) {
            await semantic.store(semScope, promptText, serialized, policy.cache.ttlSeconds);
          }
        }

        await this.emitCompleted(ctx, response.usage, cost, false, latencyMs, response.message.content);
        return { response, cacheHit: false, usage: response.usage, cost, latencyMs };
      } catch (err) {
        if (!settled) await this.deps.budget.release(ctx.principal, estimateMicros);
        throw err;
      }
    } catch (err) {
      await this.emitFailed(ctx, err);
      throw err;
    }
  }

  async *handleStream(
    ctx: RequestContext,
    externalSignal?: AbortSignal,
  ): AsyncGenerator<NormalizedChunk> {
    const req = ctx.request;
    this.applyDefaults(req);

    // Same authoritative security scan as the non-streaming path (covers templates/workflows). A
    // block throws before the try below, so it never emits request.failed (recorded as a security
    // event instead), matching the non-streaming behavior.
    const policy = ctx.policy ?? (await this.deps.policy.resolve(ctx.principal));
    await this.scanRequestMessages(ctx, policy);

    const candidates = await this.deps.routing.candidates(req);

    // Reserve budget once, from the top candidate's estimate (settled below with the actual cost).
    const firstCred = await this.deps.credentials.resolve(candidates[0]!.provider);
    const firstAdapter = this.deps.registry.create(candidates[0]!.provider, firstCred);
    const estimateMicros = this.estimateMicros(firstAdapter, {
      ...req,
      provider: candidates[0]!.provider,
      model: candidates[0]!.model,
    });
    const decision = await this.deps.budget.reserve(ctx.principal, estimateMicros);
    if (decision.blocked) throw new BudgetExceededError(`${decision.budget?.window ?? ''} budget exceeded`);

    let settled = false;
    let content = '';
    let usage: TokenUsage | undefined;
    let chosen: { adapter: ProviderAdapter; model: string } | undefined;
    let lastErr: unknown;
    try {
      // Try candidates in order. Fallback is only safe BEFORE the first token is yielded — once the
      // client has received content, switching providers would duplicate it, so a mid-stream failure
      // propagates. This gives real resilience for the common case (top provider down / cold start).
      for (let i = 0; i < candidates.length; i += 1) {
        const cand = candidates[i]!;
        const reqC: NormalizedChatRequest = { ...req, provider: cand.provider, model: cand.model };
        let yieldedThisCandidate = false;
        try {
          const cred = await this.deps.credentials.resolve(cand.provider);
          const adapter = this.deps.registry.create(cand.provider, cred);
          if (!adapter.stream) {
            throw new ProviderError(`provider '${cand.provider}' does not support streaming`, cand.provider);
          }
          // Commit ctx to this candidate up front so emitted frames + a mid-stream failure report the
          // provider actually serving the stream.
          ctx.request.provider = cand.provider;
          ctx.request.model = cand.model;
          ctx.flags.degraded = i > 0;

          const timeoutSignal = AbortSignal.timeout(this.deps.timeoutMs);
          const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
          for await (const chunk of adapter.stream(reqC, { credential: cred, signal, correlationId: ctx.correlationId })) {
            yieldedThisCandidate = true;
            if (chunk.delta) content += chunk.delta;
            if (chunk.usage) usage = chunk.usage;
            yield chunk;
          }
          chosen = { adapter, model: cand.model };
          break; // streamed to completion
        } catch (err) {
          lastErr = err;
          if (yieldedThisCandidate) throw err; // already committed to the client — cannot fall back
          this.deps.logger.warn(
            { err, provider: cand.provider },
            'stream candidate failed before first token; trying fallback',
          );
        }
      }

      if (!chosen) throw lastErr ?? new ProviderUnavailableError('all streaming candidates failed');

      const finalUsage = usage ?? this.reconstruct(chosen.adapter.countTokens(ctx.request).promptTokens, content);
      // Emit a terminal usage chunk if the provider never sent one, so the client sees the same
      // token counts the gateway metered (otherwise the Playground shows 0/0/0 on stream).
      if (!usage) yield { delta: '', usage: finalUsage };
      const cost = chosen.adapter.estimateCost(finalUsage, chosen.model);
      await this.deps.budget.settle(ctx.principal, estimateMicros, cost.amountMicros);
      settled = true;
      ctx.usage = finalUsage;
      ctx.cost = cost;
      await this.emitCompleted(ctx, finalUsage, cost, false, this.elapsed(ctx), content);
    } catch (err) {
      if (!settled) await this.deps.budget.release(ctx.principal, estimateMicros);
      await this.emitFailed(ctx, err);
      throw err;
    }
  }

  /**
   * Scan the request's final messages and apply the policy action (log / redact / block), emitting a
   * security.violation event on any finding. This is the single authoritative request-scan point:
   * direct /v1/chat calls, OpenAI-compatible calls, template-rendered prompts, and workflow steps all
   * pass through here, so content assembled after the HTTP middleware is never sent unscanned.
   * Idempotent for already-scanned text (a direct call whose body the middleware still handles for
   * embeddings would just re-scan clean) — findings only arise from content the middleware couldn't see.
   */
  private async scanRequestMessages(ctx: RequestContext, policy: EffectivePolicy): Promise<void> {
    if (!policy.security?.enabled) return;
    const messages = ctx.request.messages;
    const texts = messages.map((m) => (typeof m.content === 'string' ? m.content : ''));
    if (!texts.some((t) => t)) return;

    const result = await this.deps.security.scan(texts, policy.security, ctx.principal.organizationId);
    if (result.clean) return;

    const payload: SecurityViolationPayload = {
      correlationId: ctx.correlationId,
      organizationId: ctx.principal.organizationId,
      projectId: ctx.principal.projectId,
      apiKeyId: ctx.principal.apiKeyId,
      userId: ctx.principal.userId,
      provider: ctx.request.provider,
      model: ctx.request.model,
      action: result.decision as SecurityAction,
      severity: result.severity,
      categories: result.categories,
      sample: this.deps.securityStoreSample === false ? undefined : result.sample,
      fusedScore: result.fusedScore,
      topCategory: result.topCategory,
    };
    await this.deps.events.publish(
      makeEvent('security.violation', ctx.principal.organizationId, payload, this.now(), ctx.correlationId),
    );

    if (result.decision === 'block') {
      throw new SecurityBlockedError(
        `request blocked by security policy (detected: ${result.categories.map((c) => c.category).join(', ')})`,
      );
    }
    if (result.decision === 'redact' && result.redactedTexts) {
      ctx.request.messages = messages.map((m, i) =>
        typeof m.content === 'string' && result.redactedTexts![i] != null
          ? { ...m, content: result.redactedTexts![i]! }
          : m,
      );
    }
  }

  private async callWithRetry(
    adapter: ProviderAdapter,
    req: NormalizedChatRequest,
    credential: { apiKey?: string; baseUrl?: string },
    correlationId: string,
  ): Promise<NormalizedChatResponse> {
    let attempt = 0;
    for (;;) {
      try {
        const signal = AbortSignal.timeout(this.deps.timeoutMs);
        return await adapter.chat(req, { credential, signal, correlationId });
      } catch (err) {
        if (attempt < this.deps.retryMax && isRetryable(err)) {
          attempt += 1;
          await delay(Math.min(1000, 50 * 2 ** attempt));
          continue;
        }
        throw err;
      }
    }
  }

  private async serveFromCache(
    ctx: RequestContext,
    key: string,
    cached: string,
    semantic: boolean,
  ): Promise<ChatResult> {
    const req = ctx.request;
    const response = JSON.parse(cached) as NormalizedChatResponse;
    ctx.flags.cacheHit = true;

    const adapter = this.deps.registry.create(req.provider, {});
    const savedCost = adapter.estimateCost(response.usage, req.model);
    await this.deps.cacheEntries.recordHit({
      organizationId: ctx.principal.organizationId,
      projectId: ctx.principal.projectId,
      keyHash: key,
      provider: req.provider,
      model: req.model,
      tokensSaved: response.usage.totalTokens,
      costSavedMicros: savedCost.amountMicros,
      currency: savedCost.currency,
    });
    await this.deps.events.publish(
      makeEvent(
        'cache.hit',
        ctx.principal.organizationId,
        { keyHash: key, semantic, tokensSaved: response.usage.totalTokens, costSavedMicros: savedCost.amountMicros },
        this.now(),
        ctx.correlationId,
      ),
    );

    const latencyMs = this.elapsed(ctx);
    const cost = zeroCost(savedCost.currency);
    await this.emitCompleted(ctx, response.usage, cost, true, latencyMs, response.message.content);
    return { response, cacheHit: true, usage: response.usage, cost, latencyMs };
  }

  private estimateMicros(adapter: ProviderAdapter, req: NormalizedChatRequest): number {
    const promptTokens = adapter.countTokens(req).promptTokens;
    const completionTokens = req.params?.maxTokens ?? 512;
    return adapter.estimateCost(
      { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
      req.model,
    ).amountMicros;
  }

  private reconstruct(promptTokens: number, content: string): TokenUsage {
    const completionTokens = Math.max(1, Math.ceil(content.length / 4));
    return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true };
  }

  private now(): number {
    return this.clock.now().getTime();
  }
  private elapsed(ctx: RequestContext): number {
    return Math.max(0, this.now() - ctx.receivedAt);
  }

  private async emitCompleted(
    ctx: RequestContext,
    usage: TokenUsage,
    cost: Cost,
    cacheHit: boolean,
    latencyMs: number,
    responseText?: string,
  ): Promise<void> {
    const payload: RequestCompletedPayload = {
      correlationId: ctx.correlationId,
      organizationId: ctx.principal.organizationId,
      projectId: ctx.principal.projectId,
      apiKeyId: ctx.principal.apiKeyId,
      userId: ctx.principal.userId,
      provider: ctx.request.provider,
      model: ctx.request.model,
      status: cacheHit ? 'cached' : 'success',
      cacheHit,
      latencyMs,
      usage,
      cost,
      metadata: ctx.request.metadata,
      ...(this.deps.logPrompts
        ? { prompt: this.capturedPrompt(ctx), response: this.truncate(responseText) }
        : {}),
    };
    await this.deps.events.publish(
      makeEvent('request.completed', ctx.principal.organizationId, payload, this.now(), ctx.correlationId),
    );
  }

  /** Prompt messages captured for the log when LOG_PROMPTS is on (each content truncated). */
  private capturedPrompt(ctx: RequestContext): Array<{ role: string; content: string }> {
    return ctx.request.messages.map((m) => ({ role: m.role, content: this.truncate(m.content) ?? '' }));
  }

  private truncate(text?: string): string | undefined {
    if (text == null) return undefined;
    const max = this.deps.logPromptsMaxChars ?? 2000;
    return text.length > max ? `${text.slice(0, max)}… (+${text.length - max} chars)` : text;
  }

  private async emitFailed(ctx: RequestContext, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message.slice(0, 800) : undefined;
    const error = isDomainError(err)
      ? { type: err.type, code: err.code, message }
      : { type: 'internal_error', code: 'INTERNAL_ERROR', message };
    const payload: RequestFailedPayload = {
      correlationId: ctx.correlationId,
      organizationId: ctx.principal.organizationId,
      projectId: ctx.principal.projectId,
      apiKeyId: ctx.principal.apiKeyId,
      userId: ctx.principal.userId,
      provider: ctx.request.provider,
      model: ctx.request.model,
      latencyMs: this.elapsed(ctx),
      error,
      ...(this.deps.logPrompts ? { prompt: this.capturedPrompt(ctx) } : {}),
    };
    await this.deps.events.publish(
      makeEvent('request.failed', ctx.principal.organizationId, payload, this.now(), ctx.correlationId),
    );
  }
}
