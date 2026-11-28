/**
 * audit-recorder — persists audit.action events to the append-only audit log.
 */
import {
  type AuditActionPayload,
  type AuditRepository,
  type DomainEvent,
  type EventBus,
  type Logger,
} from '@promptshield/core';
import { newId } from '../utils/id';

export function registerAuditRecorder(
  events: EventBus,
  audit: AuditRepository,
  logger: Logger,
): void {
  events.subscribe('audit.action', async (event: DomainEvent) => {
    const p = event.payload as AuditActionPayload;
    await audit.insert({
      id: newId('audit'),
      organizationId: p.organizationId,
      actor: p.actor,
      action: p.action,
      target: p.target,
      before: p.before,
      after: p.after,
      createdAt: new Date(event.occurredAt),
    });
    logger.debug({ action: p.action, target: p.target }, 'audit recorded');
  });
}
