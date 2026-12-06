/**
 * alert-engine — evaluates the event stream into alerts with dedup + throttle, then publishes
 * alert.triggered for the dispatcher. See docs/03-core-modules.md (Alerting).
 */
import {
  type AlertInput,
  type AlertRepository,
  type AlertTriggeredPayload,
  type BudgetEventPayload,
  type DomainEvent,
  type EventBus,
  type Logger,
  type SecurityViolationPayload,
  makeEvent,
} from '@promptshield/core';
import { usdFromMicros } from '../utils/money';

const THROTTLE_SECONDS = 300;

export function registerAlertEngine(
  events: EventBus,
  alerts: AlertRepository,
  logger: Logger,
): void {
  const fire = async (event: DomainEvent, input: AlertInput): Promise<void> => {
    try {
      const { alert, fired } = await alerts.record(input, THROTTLE_SECONDS);
      if (!fired) return;
      const payload: AlertTriggeredPayload = {
        alertId: alert.id,
        organizationId: alert.organizationId,
        type: alert.type,
        severity: alert.severity,
        message: alert.message,
        context: alert.context,
      };
      await events.publish(
        makeEvent('alert.triggered', alert.organizationId, payload, event.occurredAt),
      );
    } catch (err) {
      logger.error({ err, type: input.type }, 'alert-engine failed');
    }
  };

  events.subscribe('budget.exceeded', (e) => {
    const p = e.payload as BudgetEventPayload;
    return fire(e, {
      organizationId: p.organizationId,
      type: 'budget_exceeded',
      severity: 'critical',
      message: `${p.window} budget exceeded — ${usdFromMicros(p.spentMicros)} of ${usdFromMicros(p.limitMicros)}`,
      context: { budgetId: p.budgetId, projectId: p.projectId, window: p.window },
      dedupeKey: `budget-exceeded:${p.budgetId}`,
    });
  });

  events.subscribe('budget.threshold', (e) => {
    const p = e.payload as BudgetEventPayload;
    return fire(e, {
      organizationId: p.organizationId,
      type: 'budget_threshold',
      severity: 'warning',
      message: `${p.window} budget at ${Math.round(p.pct * 100)}% — ${usdFromMicros(p.spentMicros)} of ${usdFromMicros(p.limitMicros)}`,
      context: { budgetId: p.budgetId, pct: p.pct },
      dedupeKey: `budget-threshold:${p.budgetId}`,
    });
  });

  events.subscribe('security.violation', (e) => {
    const p = e.payload as SecurityViolationPayload;
    const severity =
      p.severity === 'high' ? 'critical' : p.severity === 'medium' ? 'warning' : 'info';
    const cats = p.categories.map((c) => c.category).join(', ');
    return fire(e, {
      organizationId: p.organizationId,
      type: 'security_violation',
      severity,
      message: `Security policy ${p.action} — detected: ${cats}`,
      context: { apiKeyId: p.apiKeyId, categories: p.categories, action: p.action },
      dedupeKey: `security:${p.apiKeyId}:${p.severity}`,
    });
  });

  events.subscribe('ratelimit.exceeded', (e) => {
    const p = e.payload as { apiKeyId: string; limit: number };
    return fire(e, {
      organizationId: e.organizationId,
      type: 'rate_limited',
      severity: 'warning',
      message: `Rate limit exceeded (${p.limit}/min)`,
      context: { apiKeyId: p.apiKeyId },
      dedupeKey: `ratelimit:${p.apiKeyId}`,
    });
  });

  events.subscribe('request.failed', (e) => {
    const p = e.payload as { provider: string; error: { type: string } };
    return fire(e, {
      organizationId: e.organizationId,
      type: 'repeated_failures',
      severity: 'warning',
      message: `Provider '${p.provider}' request failed (${p.error.type})`,
      context: { provider: p.provider, error: p.error },
      dedupeKey: `failures:${p.provider}`,
    });
  });

  events.subscribe('provider.health.changed', (e) => {
    const p = e.payload as { provider: string; from: string; to: string; detail?: string };
    if (p.to === 'healthy') return; // recovery — no alert
    return fire(e, {
      organizationId: e.organizationId,
      type: 'provider_health',
      severity: p.to === 'down' ? 'critical' : 'warning',
      message: `Provider '${p.provider}' is ${p.to}${p.detail ? ` (${p.detail})` : ''}`,
      context: { provider: p.provider, from: p.from, to: p.to },
      dedupeKey: `health:${p.provider}`,
    });
  });
}
