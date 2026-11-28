import type { Alert, AlertChannel, AlertChannelRegistry, Logger } from '@promptshield/core';

export class InMemoryAlertChannelRegistry implements AlertChannelRegistry {
  private readonly channels: AlertChannel[] = [];
  register(channel: AlertChannel): void {
    this.channels.push(channel);
  }
  all(): AlertChannel[] {
    return this.channels;
  }
}

/** Always-on channel: writes the alert to the structured log. */
export class LogAlertChannel implements AlertChannel {
  readonly name = 'log';
  constructor(private readonly logger: Logger) {}
  async send(alert: Alert): Promise<void> {
    this.logger.warn(
      { alertId: alert.id, type: alert.type, severity: alert.severity, count: alert.count },
      `ALERT: ${alert.message}`,
    );
  }
}

/** Posts a Slack-compatible `{text}` payload to a configured webhook URL. */
export class WebhookAlertChannel implements AlertChannel {
  readonly name = 'webhook';
  constructor(
    private readonly url: string,
    private readonly logger: Logger,
  ) {}
  async send(alert: Alert): Promise<void> {
    try {
      await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: `🛡️ *${alert.severity.toUpperCase()}* [${alert.type}] ${alert.message}`,
          alert: { id: alert.id, type: alert.type, count: alert.count, context: alert.context },
        }),
      });
    } catch (err) {
      this.logger.warn({ err, alertId: alert.id }, 'alert webhook delivery failed');
    }
  }
}
