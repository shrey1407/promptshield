/**
 * alert-dispatcher — delivers alert.triggered events to every registered AlertChannel
 * (log, webhook, …). Channel failures are isolated so one bad channel can't block others.
 */
import {
  type Alert,
  type AlertChannelRegistry,
  type AlertRepository,
  type AlertTriggeredPayload,
  type DomainEvent,
  type EventBus,
  type Logger,
} from '@promptshield/core';

export function registerAlertDispatcher(
  events: EventBus,
  channels: AlertChannelRegistry,
  alerts: AlertRepository,
  logger: Logger,
): void {
  events.subscribe('alert.triggered', async (event: DomainEvent) => {
    const p = event.payload as AlertTriggeredPayload;
    // Rebuild a minimal Alert view for channels (avoids a repo round-trip on the hot path).
    const alert: Alert = {
      id: p.alertId,
      organizationId: p.organizationId,
      type: p.type,
      severity: p.severity,
      status: 'firing',
      message: p.message,
      context: p.context,
      dedupeKey: '',
      count: 1,
      firstSeenAt: new Date(event.occurredAt),
      lastSeenAt: new Date(event.occurredAt),
      resolvedAt: null,
    };
    void alerts; // reserved for future enrichment
    await Promise.all(
      channels
        .all()
        .map((c) =>
          c
            .send(alert)
            .catch((err) => logger.warn({ err, channel: c.name }, 'alert channel failed')),
        ),
    );
  });
}
