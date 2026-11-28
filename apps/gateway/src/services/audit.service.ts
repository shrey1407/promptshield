/**
 * AuditService — records administrative actions by emitting audit.action, which the
 * audit-recorder worker persists to the append-only audit log. See docs/09-event-flow.md.
 */
import {
  type AuthPrincipal,
  type Clock,
  type EventBus,
  type AuditActionPayload,
  makeEvent,
  systemClock,
} from '@promptshield/core';

export class AuditService {
  constructor(
    private readonly events: EventBus,
    private readonly clock: Clock = systemClock,
  ) {}

  async record(
    principal: AuthPrincipal,
    action: string,
    target: { type: string; id: string },
    changes?: { before?: unknown; after?: unknown },
  ): Promise<void> {
    const payload: AuditActionPayload = {
      organizationId: principal.organizationId,
      actor: { userId: principal.userId, apiKeyId: principal.apiKeyId },
      action,
      target,
      before: changes?.before,
      after: changes?.after,
    };
    await this.events.publish(
      makeEvent('audit.action', principal.organizationId, payload, this.clock.now().getTime()),
    );
  }
}
