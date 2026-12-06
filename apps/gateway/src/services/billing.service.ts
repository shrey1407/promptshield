/**
 * BillingService — unified credit view across LLM providers (via ProviderAdapter.getBilling)
 * and non-LLM AI services (via BalanceSource). Optional per source; unconfigured ones report
 * `available: false`. See docs/15-development-plan.md (P4.4) + balance-sources.ts.
 */
import type {
  BalanceSource,
  BillingInfo,
  CredentialResolver,
  ProviderRegistry,
} from '@promptshield/core';

export class BillingService {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly credentials: CredentialResolver,
    private readonly timeoutMs: number,
    private readonly balanceSources: BalanceSource[] = [],
  ) {}

  async snapshot(): Promise<BillingInfo[]> {
    const out: BillingInfo[] = [];

    // LLM providers.
    for (const provider of this.registry.list()) {
      const credential = await this.credentials.resolve(provider);
      const adapter = this.registry.create(provider, credential);
      if (!adapter.getBilling) {
        out.push({
          provider,
          category: 'llm',
          available: false,
          detail: 'billing API not exposed',
        });
        continue;
      }
      try {
        const signal = AbortSignal.timeout(this.timeoutMs);
        out.push({
          category: 'llm',
          ...(await adapter.getBilling({ credential, signal, correlationId: 'billing' })),
        });
      } catch (err) {
        out.push({
          provider,
          category: 'llm',
          available: false,
          detail: err instanceof Error ? err.message : 'error',
        });
      }
    }

    // Non-LLM AI services (Apify, ElevenLabs, Parallel, …).
    for (const source of this.balanceSources) {
      const signal = AbortSignal.timeout(this.timeoutMs);
      out.push(await source.fetch(signal));
    }

    return out;
  }
}
