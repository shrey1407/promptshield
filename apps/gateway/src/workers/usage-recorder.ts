/**
 * usage-recorder — the single writer of the usage log. Subscribes to request.completed /
 * request.failed and writes one RequestRecord per request, idempotently (at-least-once
 * delivery must not double-count). See docs/09-event-flow.md.
 */
import {
  type DomainEvent,
  type EventBus,
  type Logger,
  type RequestCompletedPayload,
  type RequestFailedPayload,
  type RequestRecord,
  type RequestRepository,
  emptyUsage,
  zeroCost,
} from '@promptshield/core';
import { newId } from '../utils/id';

export function registerUsageRecorder(
  events: EventBus,
  requests: RequestRepository,
  logger: Logger,
): void {
  events.subscribe('request.completed', async (event: DomainEvent) => {
    const p = event.payload as RequestCompletedPayload;
    const record: RequestRecord = {
      id: newId('rec'),
      correlationId: p.correlationId,
      organizationId: p.organizationId,
      projectId: p.projectId,
      apiKeyId: p.apiKeyId,
      userId: p.userId,
      provider: p.provider,
      model: p.model,
      status: p.status,
      cacheHit: p.cacheHit,
      latencyMs: p.latencyMs,
      usage: p.usage,
      cost: p.cost,
      ...(p.pricingUnknown ? { pricingUnknown: true } : {}), // cost is $0 only because the model is unpriced
      error: null,
      metadata: p.metadata,
      prompt: p.prompt ?? null,
      response: p.response ?? null,
      createdAt: new Date(event.occurredAt),
    };
    await requests.upsertByCorrelationId(record);
    logger.debug({ correlationId: p.correlationId, status: p.status }, 'usage recorded');
  });

  events.subscribe('request.failed', async (event: DomainEvent) => {
    const p = event.payload as RequestFailedPayload;
    const record: RequestRecord = {
      id: newId('rec'),
      correlationId: p.correlationId,
      organizationId: p.organizationId,
      projectId: p.projectId,
      apiKeyId: p.apiKeyId,
      userId: p.userId,
      provider: p.provider,
      model: p.model,
      status: 'error',
      cacheHit: false,
      latencyMs: p.latencyMs,
      usage: emptyUsage(),
      cost: zeroCost(),
      error: p.error,
      prompt: p.prompt ?? null,
      createdAt: new Date(event.occurredAt),
    };
    await requests.upsertByCorrelationId(record);
    logger.debug({ correlationId: p.correlationId, error: p.error }, 'failed request recorded');
  });
}
