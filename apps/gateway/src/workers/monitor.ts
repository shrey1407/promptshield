/**
 * monitor — periodic provider health probing + billing low-credit checks. Writes health
 * snapshots, emits provider.health.changed on status flips, and raises low-credit alerts.
 * Runs in worker/all roles. See docs/03-core-modules.md (Provider Health).
 */
import {
  type AlertRepository,
  type AlertTriggeredPayload,
  type CredentialResolver,
  type EventBus,
  type Logger,
  type ProviderHealth,
  type ProviderHealthRepository,
  type ProviderRegistry,
  makeEvent,
} from '@promptshield/core';
import type { BillingService } from '../services/billing.service';

export interface MonitorHandle {
  stop(): void;
}

export interface MonitorDeps {
  registry: ProviderRegistry;
  credentials: CredentialResolver;
  healthRepo: ProviderHealthRepository;
  alertRepo: AlertRepository;
  billing: BillingService;
  events: EventBus;
  logger: Logger;
  intervalMs: number;
  timeoutMs: number;
  lowCreditMicros: number;
}

export function startMonitor(deps: MonitorDeps): MonitorHandle {
  let running = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const probeHealth = async (): Promise<void> => {
    for (const provider of deps.registry.list()) {
      try {
        const credential = await deps.credentials.resolve(provider);
        const adapter = deps.registry.create(provider, credential);
        const signal = AbortSignal.timeout(deps.timeoutMs);
        const probe = await adapter.healthCheck({ credential, signal, correlationId: 'health' });
        const prev = await deps.healthRepo.getByProvider(provider);

        const health: ProviderHealth = {
          id: provider,
          provider,
          status: probe.status,
          latencyMs: probe.latencyMs,
          successRate: probe.status === 'healthy' ? 1 : 0,
          errorRate: probe.status === 'down' ? 1 : 0,
          checkedAt: probe.checkedAt,
          detail: probe.detail,
        };
        await deps.healthRepo.upsert(health);

        if (prev?.status !== probe.status) {
          await deps.events.publish(
            makeEvent(
              'provider.health.changed',
              'system',
              { provider, from: prev?.status ?? 'unknown', to: probe.status, detail: probe.detail },
              Date.now(),
            ),
          );
        }
      } catch (err) {
        deps.logger.warn({ err, provider }, 'health probe failed');
      }
    }
  };

  const checkBilling = async (): Promise<void> => {
    try {
      const snapshot = await deps.billing.snapshot();
      for (const b of snapshot) {
        if (b.available && b.balanceMicros != null && b.balanceMicros < deps.lowCreditMicros) {
          const { alert, fired } = await deps.alertRepo.record(
            {
              organizationId: 'system',
              type: 'low_credits',
              severity: 'warning',
              message: `${b.provider} balance low`,
              context: { provider: b.provider, balanceMicros: b.balanceMicros },
              dedupeKey: `low-credits:${b.provider}`,
            },
            3600,
          );
          if (fired) {
            const payload: AlertTriggeredPayload = {
              alertId: alert.id,
              organizationId: alert.organizationId,
              type: alert.type,
              severity: alert.severity,
              message: alert.message,
              context: alert.context,
            };
            await deps.events.publish(makeEvent('alert.triggered', 'system', payload, Date.now()));
          }
        }
      }
    } catch (err) {
      deps.logger.warn({ err }, 'billing check failed');
    }
  };

  const tick = async (): Promise<void> => {
    await probeHealth();
    await checkBilling();
    if (running) timer = setTimeout(() => void tick(), deps.intervalMs);
  };
  void tick();

  return {
    stop() {
      running = false;
      if (timer) clearTimeout(timer);
    },
  };
}
