/**
 * pickAssistant — choose a credentialed chat provider to act as an internal "assistant" for
 * gateway-side AI features (error explanations, comparison summaries). Keyed remote providers are
 * preferred (favoring the gateway default) so we don't route to a local server that probably isn't
 * running; local providers (ollama/vllm) are a last resort; `mock` is never chosen (its echo output
 * can't reason). Returns null when nothing is configured.
 */
import type { CredentialResolver, ProviderRegistry } from '@promptshield/core';

const LOCAL_PROVIDERS = new Set(['ollama', 'vllm']);

export interface Assistant {
  provider: string;
  model: string;
  credential: { apiKey?: string; baseUrl?: string };
}

export async function pickAssistant(
  registry: ProviderRegistry,
  credentials: CredentialResolver,
  defaultProvider: string,
): Promise<Assistant | null> {
  const all = registry.list().filter((n) => n !== 'mock');
  const ordered = [defaultProvider, ...all.filter((n) => n !== defaultProvider)].filter((n) => all.includes(n));

  const resolved = await Promise.all(
    ordered.map(async (provider) => ({
      provider,
      credential: await credentials.resolve(provider).catch(() => ({ apiKey: undefined, baseUrl: undefined })),
    })),
  );
  const keyed = resolved.filter((r) => !!r.credential.apiKey);
  const local = resolved.filter((r) => !r.credential.apiKey && LOCAL_PROVIDERS.has(r.provider));

  for (const { provider, credential } of [...keyed, ...local]) {
    const model = registry.create(provider, credential).listModels()[0]?.id;
    if (model) return { provider, model, credential };
  }
  return null;
}
