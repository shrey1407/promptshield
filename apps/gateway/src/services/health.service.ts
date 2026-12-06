/**
 * HealthService — reads the latest provider-health snapshots (written by the monitor worker)
 * and joins them with the registry so every registered provider appears, even unprobed ones.
 */
import type {
  ProviderHealthRepository,
  ProviderHealthStatus,
  ProviderRegistry,
  ProviderRuntimeConfig,
} from '@promptshield/core';
import { OPENAI_COMPATIBLE_PROVIDERS } from '@promptshield/providers';

/**
 * Providers that work without an API key: the mock and local OpenAI-compatible servers (catalog
 * `authScheme: 'none'`, i.e. vLLM/Ollama). Every other provider needs one.
 */
export const KEYLESS_PROVIDERS: ReadonlySet<string> = new Set([
  'mock',
  ...OPENAI_COMPATIBLE_PROVIDERS.filter((p) => p.authScheme === 'none').map((p) => p.name),
]);

/** True when the provider needs an API key and its credential has none, so it can't serve traffic. */
export const isUnconfigured = (provider: string, credential: ProviderRuntimeConfig): boolean =>
  !KEYLESS_PROVIDERS.has(provider) && !credential.apiKey;

export interface ProviderHealthView {
  provider: string;
  status: ProviderHealthStatus | 'unknown';
  latencyMs: number;
  successRate: number;
  errorRate: number;
  checkedAt: string | null;
  detail?: string;
}

export class HealthService {
  constructor(
    private readonly repo: ProviderHealthRepository,
    private readonly registry: ProviderRegistry,
  ) {}

  async comparison(): Promise<ProviderHealthView[]> {
    const latest = await this.repo.latest();
    const byProvider = new Map(latest.map((h) => [h.provider, h]));
    return this.registry.list().map((provider) => {
      const h = byProvider.get(provider);
      if (!h) {
        return {
          provider,
          status: 'unknown',
          latencyMs: 0,
          successRate: 0,
          errorRate: 0,
          checkedAt: null,
        };
      }
      return {
        provider,
        status: h.status,
        latencyMs: h.latencyMs,
        successRate: h.successRate,
        errorRate: h.errorRate,
        checkedAt: h.checkedAt instanceof Date ? h.checkedAt.toISOString() : String(h.checkedAt),
        detail: h.detail,
      };
    });
  }
}
