/**
 * EmbeddingsService — provider-agnostic embeddings. Same metering, budget and event flow as chat
 * (reserve → call → settle/release; request.completed/failed), so embeddings requests appear in
 * the usage log and cost analytics and count against spend caps.
 */
import {
  type AuthPrincipal,
  type Clock,
  type Cost,
  type CredentialResolver,
  type EventBus,
  type Logger,
  type NormalizedEmbeddingRequest,
  type NormalizedEmbeddingResponse,
  type ProviderRegistry,
  type RequestCompletedPayload,
  type RequestFailedPayload,
  isDomainError,
  InvalidRequestError,
  makeEvent,
  systemClock,
} from '@promptshield/core';
import { estimateTokens } from '@promptshield/providers';
import type { BudgetService } from './budget.service';

export interface EmbeddingsResult {
  response: NormalizedEmbeddingResponse;
  cost: Cost;
  latencyMs: number;
}

export interface EmbeddingsServiceDeps {
  registry: ProviderRegistry;
  credentials: CredentialResolver;
  events: EventBus;
  budget: BudgetService;
  logger: Logger;
  timeoutMs: number;
  clock?: Clock;
}

export class EmbeddingsService {
  private readonly clock: Clock;
  /** provider/model pairs already warned about missing pricing — warn once each. */
  private readonly unpricedWarned = new Set<string>();

  constructor(private readonly deps: EmbeddingsServiceDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  async embed(
    principal: AuthPrincipal,
    req: NormalizedEmbeddingRequest,
    correlationId: string,
    receivedAt: number,
  ): Promise<EmbeddingsResult> {
    try {
      const credential = await this.deps.credentials.resolve(req.provider);
      const adapter = this.deps.registry.create(req.provider, credential);
      if (!adapter.embeddings || !adapter.capabilities.embeddings) {
        throw new InvalidRequestError(`provider '${req.provider}' does not support embeddings`);
      }

      // Reserve the input-token estimate (an unpriced model fails closed under a blocking budget),
      // settle with the real cost, refund if the provider call fails.
      const unpriced = adapter.hasPricing?.(req.model) === false;
      const promptTokens = req.input.reduce((n, s) => n + estimateTokens(s), 0);
      const estimate = adapter.estimateCost(
        { promptTokens, completionTokens: 0, totalTokens: promptTokens },
        req.model,
      );
      const reservation = await this.deps.budget.reserve(
        principal,
        estimate.amountMicros,
        unpriced ? { provider: req.provider, model: req.model } : undefined,
      );

      let response: NormalizedEmbeddingResponse;
      try {
        const signal = AbortSignal.timeout(this.deps.timeoutMs);
        response = await adapter.embeddings(req, { credential, signal, correlationId });
      } catch (err) {
        await this.deps.budget.release(reservation);
        throw err;
      }
      const cost = adapter.estimateCost(response.usage, req.model);
      await this.deps.budget.settle(reservation, cost.amountMicros);
      if (unpriced) this.warnUnpriced(req.provider, req.model);
      const latencyMs = Math.max(0, this.clock.now().getTime() - receivedAt);

      const payload: RequestCompletedPayload = {
        correlationId,
        organizationId: principal.organizationId,
        projectId: principal.projectId,
        apiKeyId: principal.apiKeyId,
        userId: principal.userId,
        provider: req.provider,
        model: req.model,
        status: 'success',
        cacheHit: false,
        latencyMs,
        usage: response.usage,
        cost,
        ...(unpriced ? { pricingUnknown: true } : {}),
        metadata: req.metadata,
      };
      await this.deps.events.publish(
        makeEvent(
          'request.completed',
          principal.organizationId,
          payload,
          this.clock.now().getTime(),
          correlationId,
        ),
      );

      return { response, cost, latencyMs };
    } catch (err) {
      const message = err instanceof Error ? err.message.slice(0, 800) : undefined;
      const error = isDomainError(err)
        ? { type: err.type, code: err.code, message }
        : { type: 'internal_error', code: 'INTERNAL_ERROR', message };
      const payload: RequestFailedPayload = {
        correlationId,
        organizationId: principal.organizationId,
        projectId: principal.projectId,
        apiKeyId: principal.apiKeyId,
        userId: principal.userId,
        provider: req.provider,
        model: req.model,
        latencyMs: Math.max(0, this.clock.now().getTime() - receivedAt),
        error,
      };
      await this.deps.events.publish(
        makeEvent(
          'request.failed',
          principal.organizationId,
          payload,
          this.clock.now().getTime(),
          correlationId,
        ),
      );
      throw err;
    }
  }

  private warnUnpriced(provider: string, model: string): void {
    const id = `${provider}/${model}`;
    if (this.unpricedWarned.has(id)) return;
    this.unpricedWarned.add(id);
    this.deps.logger.warn(
      { provider, model },
      'embedding model has no known pricing: its cost is recorded as $0 (flagged pricingUnknown) and blocking budgets fail closed',
    );
  }
}
