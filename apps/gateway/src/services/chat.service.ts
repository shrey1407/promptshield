/**
 * ChatService — orchestrates one chat request end-to-end (docs/04-request-lifecycle.md).
 * Provider allowlist → security scan → exact cache → semantic cache → routing (ordered
 * candidates) → provider call with retry + cross-provider fallback → normalize → cost → cache
 * store → emit events. Budget is reserved once and settled/released around the whole attempt.
 * Provider- and DB-agnostic.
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
  type ProviderRegistry,
  type ProviderRuntimeConfig,
  type RequestContext,
  type RequestCompletedPayload,
  type RequestFailedPayload,
  type RequestStatus,
  type RoutingCandidate,
  type SecurityAction,
  type SecurityViolationPayload,
  type SemanticCache,
  type TokenUsage,
  emptyUsage,
  isDomainError,
  makeEvent,
  ForbiddenError,
  ProviderError,
  ProviderTimeoutError,
  ProviderUnavailableError,
  SecurityBlockedError,
  systemClock,
  zeroCost,
} from '@promptshield/core';
import type { PolicyService } from './policy.service';
import type { SecurityService } from './security.service';
import type { BudgetReservation, BudgetService } from './budget.service';
import type { RoutingService } from './routing.service';
import type { PromptOptimizer } from './prompt-optimizer';
import { cacheKey, isCacheable, semanticKey } from './cache-key';

export interface ChatResult {
  response: NormalizedChatResponse;
  cacheHit: boolean;
  usage: TokenUsage;
  cost: Cost;
  latencyMs: number;
}

export interface ChatServiceDeps {
  registry: ProviderRegistry;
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

/** The candidate that answered (or is streaming) a request. */
interface ServedTarget extends RoutingCandidate {
  adapter: ProviderAdapter;
}

/** A cached answer plus the candidate that produced it — routing may have picked another provider. */
type CachedResponse = NormalizedChatResponse & { servedBy?: RoutingCandidate };

interface ResolvedAdapter {
  credential: ProviderRuntimeConfig;
  adapter: ProviderAdapter;
}

/** What one request.completed event reports. */
interface Completion {
  status: RequestStatus;
  usage: TokenUsage;
  cost: Cost;
  latencyMs: number;
  responseText?: string;
  pricingUnknown?: boolean;
}

const isRetryable = (err: unknown): boolean =>
  err instanceof ProviderTimeoutError ||
  err instanceof ProviderUnavailableError ||
  (err instanceof ProviderError && err.retryable);

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class ChatService {
  private readonly clock: Clock;
  /** provider/model pairs already warned about missing pricing — warn once each, not per request. */
  private readonly unpricedWarned = new Set<string>();
  /** Per-request credential/adapter resolutions (see adapterFor); entries die with the request. */
  private readonly resolvedAdapters = new WeakMap<
    RequestContext,
    Map<string, Promise<ResolvedAdapter>>
  >();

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
    this.authorizeProviders(ctx);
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
    const sem =
      cacheable && policy.cache.semantic
        ? semanticKey(policy.cache.scope, ctx.principal, req)
        : null;

    try {
      if (cacheable) {
        const exact = await cache.get(key);
        if (exact) return await this.serveFromCache(ctx, key, exact, false);
        await events.publish(
          makeEvent(
            'cache.miss',
            ctx.principal.organizationId,
            { keyHash: key },
            this.now(),
            ctx.correlationId,
          ),
        );
        if (sem) {
          const hit = await semantic.lookup(sem.scope, sem.text, policy.cache.semanticThreshold);
          if (hit) return await this.serveFromCache(ctx, key, hit, true);
        }
      }

      // ── Route → try candidates with retry + fallback ──
      const candidates = await this.deps.routing.candidates(req);
      const reservation = await this.reserveBudget(ctx, candidates);
      try {
        let response: NormalizedChatResponse | undefined;
        let served: ServedTarget | undefined;
        let lastErr: unknown;
        for (let i = 0; i < candidates.length && !served; i += 1) {
          const cand = candidates[i]!;
          try {
            const { credential, adapter } = await this.adapterFor(ctx, cand.provider);
            const reqC: NormalizedChatRequest = {
              ...req,
              provider: cand.provider,
              model: cand.model,
            };
            response = await this.callWithRetry(adapter, reqC, credential, ctx.correlationId);
            served = { adapter, ...cand };
            ctx.request.provider = cand.provider;
            ctx.request.model = cand.model;
            ctx.flags.degraded = i > 0;
          } catch (err) {
            lastErr = err;
            this.deps.logger.warn(
              { err, provider: cand.provider },
              'candidate failed; trying fallback',
            );
          }
        }
        if (!response || !served) {
          throw lastErr ?? new ProviderUnavailableError('all routing candidates failed');
        }

        const cost = served.adapter.estimateCost(response.usage, served.model);
        await this.deps.budget.settle(reservation, cost.amountMicros);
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
          const cached: CachedResponse = {
            ...response,
            servedBy: { provider: served.provider, model: served.model },
          };
          const serialized = JSON.stringify(cached);
          await cache.set(key, serialized, policy.cache.ttlSeconds);
          if (sem) await semantic.store(sem.scope, sem.text, serialized, policy.cache.ttlSeconds);
        }

        await this.emitCompleted(ctx, {
          status: 'success',
          usage: response.usage,
          cost,
          latencyMs,
          responseText: response.message.content,
          pricingUnknown: this.isUnpriced(served),
        });
        return { response, cacheHit: false, usage: response.usage, cost, latencyMs };
      } catch (err) {
        // Refund the reservation — a no-op if it was already settled (closing is idempotent).
        await this.deps.budget.release(reservation);
        throw err;
      }
    } catch (err) {
      await this.emitFailed(ctx, err);
      throw err;
    }
  }

  /**
   * Streaming variant. Everything that can fail before the first token (routing, budget, every
   * candidate erroring) throws from the first `next()` and emits request.failed, like handle().
   * Once a chunk has been yielded the stream is committed to that candidate. If the client goes
   * away (`clientSignal` aborts, or the consumer stops iterating) the upstream call is cancelled
   * and only what was actually generated is billed, recorded with status `cancelled`.
   */
  async *handleStream(
    ctx: RequestContext,
    clientSignal?: AbortSignal,
  ): AsyncGenerator<NormalizedChunk> {
    const req = ctx.request;
    this.authorizeProviders(ctx);
    this.applyDefaults(req);

    // Same authoritative security scan as handle() (covers templates/workflows). A block throws
    // before the try below, so it's recorded only as a security event, never as request.failed.
    const policy = ctx.policy ?? (await this.deps.policy.resolve(ctx.principal));
    await this.scanRequestMessages(ctx, policy);

    const cancelled = (): boolean => clientSignal?.aborted === true;
    let reservation: BudgetReservation | undefined;
    let served: ServedTarget | undefined; // set at the first chunk — no fallback after that
    let content = '';
    let usage: TokenUsage | undefined;
    let recorded = false; // budget closed + request event emitted (exactly once)
    try {
      const candidates = await this.deps.routing.candidates(req);
      reservation = await this.reserveBudget(ctx, candidates);

      let lastErr: unknown;
      for (let i = 0; i < candidates.length && !served; i += 1) {
        const cand = candidates[i]!;
        const reqC: NormalizedChatRequest = { ...req, provider: cand.provider, model: cand.model };
        try {
          const { credential, adapter } = await this.adapterFor(ctx, cand.provider);
          if (!adapter.stream) {
            throw new ProviderError(
              `provider '${cand.provider}' does not support streaming`,
              cand.provider,
            );
          }
          // Commit ctx to this candidate up front so emitted frames + a mid-stream failure report the
          // provider actually serving the stream.
          ctx.request.provider = cand.provider;
          ctx.request.model = cand.model;
          ctx.flags.degraded = i > 0;

          const timeout = AbortSignal.timeout(this.deps.timeoutMs);
          const signal = clientSignal ? AbortSignal.any([clientSignal, timeout]) : timeout;
          const target: ServedTarget = { adapter, ...cand };
          for await (const chunk of adapter.stream(reqC, {
            credential,
            signal,
            correlationId: ctx.correlationId,
          })) {
            served = target;
            if (chunk.delta) content += chunk.delta;
            if (chunk.usage) usage = chunk.usage;
            yield chunk;
            // Stop even when an adapter ignores the signal; leaving the loop cancels its body read.
            if (cancelled()) throw clientSignal!.reason;
          }
          served = target; // a stream that ended without any chunk still completed
        } catch (err) {
          // Once a chunk reached the client, switching providers would duplicate content; and a
          // client abort must not start a fallback request nobody is waiting for.
          if (served || cancelled()) throw err;
          lastErr = err;
          this.deps.logger.warn(
            { err, provider: cand.provider },
            'stream candidate failed before first token; trying fallback',
          );
        }
      }
      if (!served) throw lastErr ?? new ProviderUnavailableError('all streaming candidates failed');

      const finalUsage =
        usage ?? this.reconstruct(served.adapter.countTokens(ctx.request).promptTokens, content);
      const cost = served.adapter.estimateCost(finalUsage, served.model);
      await this.deps.budget.settle(reservation, cost.amountMicros);
      ctx.usage = finalUsage;
      ctx.cost = cost;
      await this.emitCompleted(ctx, {
        status: 'success',
        usage: finalUsage,
        cost,
        latencyMs: this.elapsed(ctx),
        responseText: content,
        pricingUnknown: this.isUnpriced(served),
      });
      recorded = true;
      // Emit a terminal usage chunk if the provider never sent one, so the client sees the same
      // token counts the gateway metered (otherwise the Playground shows 0/0/0 on stream).
      if (!usage) yield { delta: '', usage: finalUsage };
    } catch (err) {
      if (recorded) throw err;
      recorded = true;
      if (cancelled()) {
        await this.recordCancelled(ctx, reservation, served, content, usage);
        return; // the client is gone — there's no one to report the error to
      }
      // Tokens already streamed were generated (and billed) upstream, so they count; else refund.
      await this.closeReservation(reservation, this.streamedSoFar(ctx, served, content, usage));
      await this.emitFailed(ctx, err);
      throw err;
    } finally {
      // The consumer stopped pulling (generator.return() — e.g. the HTTP client went away).
      if (!recorded) await this.recordCancelled(ctx, reservation, served, content, usage);
    }
  }

  /**
   * Enforce the key's provider allowlist on EVERY routing candidate. This is the single choke point
   * for /v1/chat, the OpenAI/Anthropic surfaces, templates and workflow steps. Disallowed candidates
   * are dropped (narrowing the routing spec, so the cache key reflects it); none left ⇒ 403.
   */
  private authorizeProviders(ctx: RequestContext): void {
    const allowed = ctx.principal.allowedProviders;
    if (!allowed) return;
    const req = ctx.request;
    const routed = req.routing?.candidates ?? [];
    const requested = routed.length > 0 ? routed : [{ provider: req.provider, model: req.model }];
    const permitted = requested.filter((c) => allowed.includes(c.provider));
    if (permitted.length === 0) {
      const names = [...new Set(requested.map((c) => c.provider))];
      throw new ForbiddenError(
        names.length === 1
          ? `api key is not allowed to use provider '${names[0]}'`
          : `api key is not allowed to use any of the requested providers (${names.join(', ')})`,
      );
    }
    if (routed.length > 0) req.routing = { ...req.routing, candidates: permitted };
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

    const result = await this.deps.security.scan(
      texts,
      policy.security,
      ctx.principal.organizationId,
      messages.map((m) => m.role),
    );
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
      makeEvent(
        'security.violation',
        ctx.principal.organizationId,
        payload,
        this.now(),
        ctx.correlationId,
      ),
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

  /**
   * Reserve budget once for the whole attempt, from the top candidate's estimate. Any candidate may
   * end up serving, so if one is unpriced (its spend would read $0) a blocking budget fails closed.
   */
  private async reserveBudget(
    ctx: RequestContext,
    candidates: RoutingCandidate[],
  ): Promise<BudgetReservation> {
    const top = candidates[0]!;
    const { adapter } = await this.adapterFor(ctx, top.provider);
    const estimateMicros = this.estimateMicros(adapter, {
      ...ctx.request,
      provider: top.provider,
      model: top.model,
    });

    let unpriced: RoutingCandidate | undefined;
    for (const c of candidates) {
      if (!this.deps.registry.has(c.provider)) continue; // fails (and falls back) in the call loop
      if ((await this.adapterFor(ctx, c.provider)).adapter.hasPricing?.(c.model) === false) {
        unpriced = c;
        break;
      }
    }
    return this.deps.budget.reserve(ctx.principal, estimateMicros, unpriced);
  }

  /** Close a reservation at what was actually spent: settle a partial result, refund otherwise. */
  private async closeReservation(
    reservation: BudgetReservation | undefined,
    spent?: { cost: Cost },
  ): Promise<void> {
    if (!reservation) return;
    if (spent) await this.deps.budget.settle(reservation, spent.cost.amountMicros);
    else await this.deps.budget.release(reservation);
  }

  /** Usage + cost of what a stream actually delivered (prompt + streamed text), if anything was. */
  private streamedSoFar(
    ctx: RequestContext,
    served: ServedTarget | undefined,
    content: string,
    reported: TokenUsage | undefined,
  ): { usage: TokenUsage; cost: Cost } | undefined {
    if (!served || (!content && !reported)) return undefined;
    const usage =
      reported ?? this.reconstruct(served.adapter.countTokens(ctx.request).promptTokens, content);
    return { usage, cost: served.adapter.estimateCost(usage, served.model) };
  }

  /** The client went away mid-request: bill only what was generated, and log it as `cancelled`. */
  private async recordCancelled(
    ctx: RequestContext,
    reservation: BudgetReservation | undefined,
    served: ServedTarget | undefined,
    content: string,
    reported: TokenUsage | undefined,
  ): Promise<void> {
    const spent = this.streamedSoFar(ctx, served, content, reported);
    await this.closeReservation(reservation, spent);
    ctx.usage = spent?.usage;
    ctx.cost = spent?.cost;
    await this.emitCompleted(ctx, {
      status: 'cancelled',
      usage: spent?.usage ?? emptyUsage(),
      cost: spent?.cost ?? zeroCost(),
      latencyMs: this.elapsed(ctx),
      responseText: content,
      pricingUnknown: spent && served ? this.isUnpriced(served) : undefined,
    });
  }

  /** True when the model has no known price (its cost reads $0). Warns once per provider/model. */
  private isUnpriced(target: ServedTarget): boolean {
    if (target.adapter.hasPricing?.(target.model) !== false) return false;
    const id = `${target.provider}/${target.model}`;
    if (!this.unpricedWarned.has(id)) {
      this.unpricedWarned.add(id);
      this.deps.logger.warn(
        { provider: target.provider, model: target.model },
        'model has no known pricing: its cost is recorded as $0 (flagged pricingUnknown) and blocking budgets fail closed',
      );
    }
    return true;
  }

  /**
   * Resolve a provider's credential + adapter once per request and reuse it for every lookup in that
   * request (budget estimate, pricing check, the call itself). Resolving is not free of side effects:
   * multi-key rotation (`<PROVIDER>_API_KEYS`) advances on every resolve, so repeated lookups would
   * pin traffic to one key.
   */
  private adapterFor(ctx: RequestContext, provider: string): Promise<ResolvedAdapter> {
    let perRequest = this.resolvedAdapters.get(ctx);
    if (!perRequest) {
      perRequest = new Map();
      this.resolvedAdapters.set(ctx, perRequest);
    }
    let resolved = perRequest.get(provider);
    if (!resolved) {
      resolved = this.deps.credentials.resolve(provider).then((credential) => ({
        credential,
        adapter: this.deps.registry.create(provider, credential),
      }));
      perRequest.set(provider, resolved);
    }
    return resolved;
  }

  private async callWithRetry(
    adapter: ProviderAdapter,
    req: NormalizedChatRequest,
    credential: ProviderRuntimeConfig,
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
    const { servedBy, ...response } = JSON.parse(cached) as CachedResponse;
    ctx.flags.cacheHit = true;
    // Attribute the hit to the candidate that actually produced the answer.
    if (servedBy) {
      ctx.request.provider = servedBy.provider;
      ctx.request.model = servedBy.model;
    }
    const req = ctx.request;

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
        {
          keyHash: key,
          semantic,
          tokensSaved: response.usage.totalTokens,
          costSavedMicros: savedCost.amountMicros,
        },
        this.now(),
        ctx.correlationId,
      ),
    );

    const latencyMs = this.elapsed(ctx);
    const cost = zeroCost(savedCost.currency);
    await this.emitCompleted(ctx, {
      status: 'cached',
      usage: response.usage,
      cost,
      latencyMs,
      responseText: response.message.content,
    });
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
    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      estimated: true,
    };
  }

  private now(): number {
    return this.clock.now().getTime();
  }
  private elapsed(ctx: RequestContext): number {
    return Math.max(0, this.now() - ctx.receivedAt);
  }

  private async emitCompleted(ctx: RequestContext, c: Completion): Promise<void> {
    const payload: RequestCompletedPayload = {
      correlationId: ctx.correlationId,
      organizationId: ctx.principal.organizationId,
      projectId: ctx.principal.projectId,
      apiKeyId: ctx.principal.apiKeyId,
      userId: ctx.principal.userId,
      provider: ctx.request.provider,
      model: ctx.request.model,
      status: c.status,
      cacheHit: c.status === 'cached',
      latencyMs: c.latencyMs,
      usage: c.usage,
      cost: c.cost,
      ...(c.pricingUnknown ? { pricingUnknown: true } : {}),
      metadata: ctx.request.metadata,
      ...(this.deps.logPrompts
        ? { prompt: this.capturedPrompt(ctx), response: this.truncate(c.responseText) }
        : {}),
    };
    await this.deps.events.publish(
      makeEvent(
        'request.completed',
        ctx.principal.organizationId,
        payload,
        this.now(),
        ctx.correlationId,
      ),
    );
  }

  /** Prompt messages captured for the log when LOG_PROMPTS is on (each content truncated). */
  private capturedPrompt(ctx: RequestContext): Array<{ role: string; content: string }> {
    return ctx.request.messages.map((m) => ({
      role: m.role,
      content: this.truncate(m.content) ?? '',
    }));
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
      makeEvent(
        'request.failed',
        ctx.principal.organizationId,
        payload,
        this.now(),
        ctx.correlationId,
      ),
    );
  }
}
