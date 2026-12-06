import type { CredentialResolver, ProviderName, ProviderRuntimeConfig } from '@promptshield/core';

/**
 * Env-backed credential resolver. Reads `<PROVIDER>_API_KEY` / `<PROVIDER>_BASE_URL`
 * (e.g. OPENAI_API_KEY, GROQ_API_KEY). Supports **multi-key rotation** via
 * `<PROVIDER>_API_KEYS` (comma-separated) — round-robined per call to spread load and dodge
 * per-key rate limits (docs/15-development-plan.md P5.2). Phase 4's file resolver wraps this.
 */
export class EnvCredentialResolver implements CredentialResolver {
  private readonly rotation = new Map<string, number>();

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async resolve(provider: ProviderName): Promise<ProviderRuntimeConfig> {
    const up = provider.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    let apiKey = this.env[`${up}_API_KEY`];

    const multi = this.env[`${up}_API_KEYS`];
    if (multi) {
      const keys = multi
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (keys.length > 0) {
        const i = (this.rotation.get(up) ?? 0) % keys.length;
        this.rotation.set(up, i + 1);
        apiKey = keys[i];
      }
    }

    return { apiKey, baseUrl: this.env[`${up}_BASE_URL`] };
  }
}
