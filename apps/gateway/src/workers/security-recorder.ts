/**
 * security-recorder — persists security.violation events to the security feed.
 */
import {
  type DomainEvent,
  type EventBus,
  type Logger,
  type SecurityEventRepository,
  type SecurityViolationPayload,
} from '@promptshield/core';
import { newId } from '../utils/id';

export function registerSecurityRecorder(
  events: EventBus,
  securityEvents: SecurityEventRepository,
  logger: Logger,
): void {
  events.subscribe('security.violation', async (event: DomainEvent) => {
    const p = event.payload as SecurityViolationPayload;
    await securityEvents.insert({
      id: newId('sec'),
      correlationId: p.correlationId,
      organizationId: p.organizationId,
      projectId: p.projectId,
      apiKeyId: p.apiKeyId,
      userId: p.userId,
      provider: p.provider,
      model: p.model,
      action: p.action,
      severity: p.severity,
      categories: p.categories,
      sample: p.sample ?? null,
      fusedScore: p.fusedScore ?? null,
      topCategory: p.topCategory ?? null,
      createdAt: new Date(event.occurredAt),
    });
    logger.debug({ action: p.action, categories: p.categories.length }, 'security event recorded');
  });
}
