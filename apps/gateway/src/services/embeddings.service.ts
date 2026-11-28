/**
 * EmbeddingsService — provider-agnostic embeddings. Same metering + event flow as chat,
 * so embeddings requests appear in the usage log and cost analytics too.
 */
import {
  type AuthPrincipal,
  type Clock,
  type Cost,
  type CredentialResolver,
  type EventBus,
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

export interface EmbeddingsResult {
  response: NormalizedEmbeddingResponse;
  cost: Cost;
  latencyMs: number;
}

export interface EmbeddingsServiceDeps {
  registry: ProviderRegistry;
  credentials: CredentialResolver;
  events: EventBus;
  timeoutMs: number;
  clock?: Clock;
}

export class EmbeddingsService {
  private readonly clock: Clock;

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

      const signal = AbortSignal.timeout(this.deps.timeoutMs);
      const response = await adapter.embeddings(req, { credential, signal, correlationId });
      const cost = adapter.estimateCost(response.usage, req.model);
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
        metadata: req.metadata,
      };
      await this.deps.events.publish(
        makeEvent('request.completed', principal.organizationId, payload, this.clock.now().getTime(), correlationId),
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
        makeEvent('request.failed', principal.organizationId, payload, this.clock.now().getTime(), correlationId),
      );
      throw err;
    }
  }
}
