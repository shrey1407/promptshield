/**
 * monitor — periodic provider health probing + billing low-credit checks. Writes health
 * snapshots, emits provider.health.changed on status flips, and raises low-credit alerts.
 * Providers that need an API key but have none are recorded as 'unconfigured' without probing.
 * Runs in worker/all roles. See docs/03-core-modules.md (Provider Health).
 */
import {
  type AlertRepository,
  type AlertTriggeredPayload,
  type CredentialResolver,
  type EventBus,
  type HealthProbe,
  type Logger,
  type ProviderHealth,
  type ProviderHealthRepository,
  type ProviderHealthStatus,
  type ProviderRegistry,
  SYSTEM_ORGANIZATION_ID,
  makeEvent,
} from '@promptshield/core';
import type { BillingService } from '../services/billing.service';
import { KEYLESS_PROVIDERS, isUnconfigured } from '../services/health.service';

/**
 * Whether a status flip is announced as provider.health.changed (and so may alert).
 *  - Gaining or losing an API key is a configuration change, not an incident: transitions into
 *    or out of 'unconfigured' stay quiet.
 *  - A keyless local server (vLLM/Ollama) that nobody started isn't an outage, so its 'down' is
 *    announced only when it was last seen up. A fresh clone stays quiet; healthy → down still alerts.
 */
export function isAnnouncedChange(
  provider: string,
  from: ProviderHealthStatus | undefined,
  to: ProviderHealthStatus,
): boolean {
  // Removing a key is configuration, not an outage; a newly configured provider that comes up
  // healthy isn't news. But one that comes up down/degraded (bad key, provider outage) is.
  if (from === to || to === 'unconfigured') return false;
  if (from === 'unconfigured' && to === 'healthy') return false;
  if (to === 'down' && KEYLESS_PROVIDERS.has(provider))
    return from === 'healthy' || from === 'degraded';
  return true;
}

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

export type ProbeDeps = Pick<
  MonitorDeps,
  'registry' | 'credentials' | 'healthRepo' | 'events' | 'logger' | 'timeoutMs'
>;

/** One health pass over every registered provider: snapshot each, announce real status flips. */
export async function probeProviders(deps: ProbeDeps): Promise<void> {
  for (const provider of deps.registry.list()) {
    try {
      const credential = await deps.credentials.resolve(provider);
      const probe: HealthProbe = isUnconfigured(provider, credential)
        ? {
            status: 'unconfigured',
            latencyMs: 0,
            checkedAt: new Date(),
            detail: 'no API key configured',
          }
        : await deps.registry.create(provider, credential).healthCheck({
            credential,
            signal: AbortSignal.timeout(deps.timeoutMs),
            correlationId: 'health',
          });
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

      if (isAnnouncedChange(provider, prev?.status, probe.status)) {
        await deps.events.publish(
          makeEvent(
            'provider.health.changed',
            SYSTEM_ORGANIZATION_ID,
            { provider, from: prev?.status ?? 'unknown', to: probe.status, detail: probe.detail },
            Date.now(),
          ),
        );
      }
    } catch (err) {
      deps.logger.warn({ err, provider }, 'health probe failed');
    }
  }
}

/** One billing pass: raise a gateway-wide low-credit alert for any balance under the threshold. */
async function checkBilling(deps: MonitorDeps): Promise<void> {
  try {
    const snapshot = await deps.billing.snapshot();
    for (const b of snapshot) {
      if (b.available && b.balanceMicros != null && b.balanceMicros < deps.lowCreditMicros) {
        const { alert, fired } = await deps.alertRepo.record(
          {
            organizationId: SYSTEM_ORGANIZATION_ID,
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
          await deps.events.publish(
            makeEvent('alert.triggered', SYSTEM_ORGANIZATION_ID, payload, Date.now()),
          );
        }
      }
    }
  } catch (err) {
    deps.logger.warn({ err }, 'billing check failed');
  }
}

export function startMonitor(deps: MonitorDeps): MonitorHandle {
  let running = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tick = async (): Promise<void> => {
    await probeProviders(deps);
    await checkBilling(deps);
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
