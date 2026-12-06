import type { Request, Response } from 'express';
import type { CredentialResolver, ProviderRegistry } from '@promptshield/core';
import { OPENAI_COMPATIBLE_PROVIDERS } from '@promptshield/providers';
import { PROMPTSHIELD_VERSION } from '@promptshield/shared';
import type { Config } from '../../config';
import { KEYLESS_PROVIDERS, isUnconfigured } from '../../services/health.service';

/** GET /health — liveness. */
export function healthController() {
  return (_req: Request, res: Response): void => {
    res.status(200).json({ status: 'ok', version: PROMPTSHIELD_VERSION });
  };
}

/**
 * GET /api/meta — a safe, read-only snapshot of what the gateway is doing right now: active
 * features, backends, and which providers have credentials wired. No secrets are returned (only
 * whether a key is present). Powers the dashboard's "Get Started" + connection status so users
 * can see the gateway's capabilities without reading env files. See docs/06-api-design.md.
 */
export function metaController(
  registry: ProviderRegistry,
  credentials: CredentialResolver,
  config: Config,
) {
  return async (_req: Request, res: Response): Promise<void> => {
    const providers = await Promise.all(
      registry.list().map(async (name) => {
        const adapter = registry.create(name, {});
        const cred = await credentials.resolve(name).catch(() => ({ apiKey: undefined }));
        return {
          name,
          capabilities: adapter.capabilities,
          // Keyless providers (mock + local servers) are usable whenever they're reachable.
          local: KEYLESS_PROVIDERS.has(name),
          // Same rule the health monitor uses for 'unconfigured', so the two views agree.
          configured: !isUnconfigured(name, cred),
        };
      }),
    );

    res.status(200).json({
      version: PROMPTSHIELD_VERSION,
      defaultProvider: config.DEFAULT_PROVIDER,
      backends: {
        storage: config.STORAGE,
        cache: config.CACHE,
        eventBus: config.EVENT_BUS,
        role: config.ROLE,
      },
      features: {
        cache: {
          enabled: config.CACHE_ENABLED,
          ttlSeconds: config.CACHE_TTL_SECONDS,
          scope: config.CACHE_SCOPE,
          semantic: config.CACHE_SEMANTIC,
        },
        security: {
          enabled: config.SECURITY_ENABLED,
          onViolation: config.SECURITY_ON_VIOLATION,
          scanResponses: config.SECURITY_SCAN_RESPONSES,
          storeSample: config.SECURITY_STORE_SAMPLE,
          injectionLlm: config.SECURITY_INJECTION_LLM,
          injectionBackend: config.SECURITY_INJECTION_URL ? 'http' : 'llm',
          piiNer: config.SECURITY_PII_NER,
          piiNerWired: !!config.SECURITY_PII_NER_URL,
          secretsScanner: config.SECURITY_SECRETS,
          secretsScannerWired: !!config.SECURITY_SECRETS_URL,
          fusion: config.SECURITY_FUSION,
          fusionAdaptive: config.SECURITY_FUSION_ADAPTIVE,
        },
        rateLimit: { rpm: config.RATE_LIMIT_RPM, apiRpm: config.API_RATE_LIMIT_RPM },
        routing: { strategy: config.DEFAULT_ROUTING_STRATEGY, retryMax: config.RETRY_MAX },
        auth: { strategy: config.AUTH_STRATEGY },
        logging: { prompts: config.LOG_PROMPTS, maxChars: config.LOG_PROMPTS_MAX_CHARS },
      },
      capabilities: {
        streaming: true,
        embeddings: true,
        audio: true,
        workflows: true,
        budgets: true,
        security: config.SECURITY_ENABLED,
      },
      providers: providers.sort((a, b) => Number(b.configured) - Number(a.configured)),
    });
  };
}

/** GET /v1/models — union of models across registered providers. */
export function modelsController(registry: ProviderRegistry) {
  return (_req: Request, res: Response): void => {
    const created = Math.floor(Date.now() / 1000);
    const data = registry.list().flatMap((name) => {
      const adapter = registry.create(name, {});
      return adapter.listModels().map((m) => ({
        // OpenAI-list fields (so `client.models.list()` works over /v1/models) …
        id: m.id,
        object: 'model' as const,
        created,
        owned_by: name,
        // … plus PromptShield extras the dashboard uses (extra fields; OpenAI clients ignore them).
        provider: name,
        context_window: m.contextWindow,
        pricing: {
          input_per_1k_micros: m.pricing.inputPer1kMicros,
          output_per_1k_micros: m.pricing.outputPer1kMicros,
          currency: m.pricing.currency,
        },
      }));
    });
    res.status(200).json({ object: 'list', data });
  };
}

/** GET /v1/providers — registered providers + capabilities. */
export function providersController(registry: ProviderRegistry) {
  return (_req: Request, res: Response): void => {
    const data = registry.list().map((name) => {
      const adapter = registry.create(name, {});
      return { name, capabilities: adapter.capabilities };
    });
    res.status(200).json({ data });
  };
}

interface LiveModel {
  id: string;
  context_window?: number;
  pricing?: { input_per_1k_micros: number; output_per_1k_micros: number; currency: string } | null;
}

/** Static catalog models for a provider (the fallback when live discovery is unavailable). */
function catalogModels(registry: ProviderRegistry, provider: string): LiveModel[] {
  return registry
    .create(provider, {})
    .listModels()
    .map((m) => ({
      id: m.id,
      context_window: m.contextWindow,
      pricing: {
        input_per_1k_micros: m.pricing.inputPer1kMicros,
        output_per_1k_micros: m.pricing.outputPer1kMicros,
        currency: m.pricing.currency,
      },
    }));
}

/** OpenRouter-style per-token USD price string → per-1K-token micro-units. */
function per1kMicros(perTokenUsd: unknown): number {
  const n = typeof perTokenUsd === 'string' ? parseFloat(perTokenUsd) : Number(perTokenUsd);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1000 * 1_000_000);
}

/**
 * GET /api/models/live?provider=<name> — the provider's *real* model list, fetched from its
 * OpenAI-compatible `GET /models` endpoint (e.g. OpenRouter's ~300 models with pricing). Falls
 * back to the static catalog if the provider has no live endpoint, needs a key it lacks, errors,
 * or times out. `provider` is validated against the registry so it can't point us at an arbitrary
 * host (no SSRF). Returns model ids + context window + pricing (when the provider reports it).
 */
export function liveModelsController(registry: ProviderRegistry, credentials: CredentialResolver) {
  return async (req: Request, res: Response): Promise<void> => {
    const provider = String(req.query.provider ?? '');
    if (!provider || !registry.list().includes(provider)) {
      res
        .status(400)
        .json({ error: { message: `unknown provider '${provider}'`, code: 'INVALID_REQUEST' } });
      return;
    }

    const def = OPENAI_COMPATIBLE_PROVIDERS.find((p) => p.name === provider);
    const cred = await credentials
      .resolve(provider)
      .catch(() => ({ apiKey: undefined, baseUrl: undefined }));
    const baseUrl = cred.baseUrl ?? def?.defaultBaseUrl;

    const fallback = (error?: string): void => {
      res.status(200).json({
        provider,
        source: 'catalog',
        ...(error ? { error } : {}),
        models: catalogModels(registry, provider),
      });
    };

    // Only OpenAI-compatible providers expose a discoverable /models endpoint here.
    if (!def || !baseUrl) return fallback();

    try {
      const upstream = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
        headers: cred.apiKey ? { authorization: `Bearer ${cred.apiKey}` } : {},
        signal: AbortSignal.timeout(8000),
      });
      if (!upstream.ok) return fallback(`HTTP ${upstream.status}`);
      const body = (await upstream.json()) as {
        data?: Array<{
          id?: string;
          context_length?: number;
          context_window?: number;
          pricing?: { prompt?: unknown; completion?: unknown };
        }>;
      };
      const models: LiveModel[] = (body.data ?? [])
        .filter((m) => typeof m.id === 'string' && m.id)
        .map((m) => {
          const input = per1kMicros(m.pricing?.prompt);
          const output = per1kMicros(m.pricing?.completion);
          return {
            id: m.id as string,
            context_window: m.context_length ?? m.context_window,
            pricing: m.pricing
              ? { input_per_1k_micros: input, output_per_1k_micros: output, currency: 'USD' }
              : null,
          };
        })
        .sort((a, b) => a.id.localeCompare(b.id));
      if (models.length === 0) return fallback('empty model list');
      res.status(200).json({ provider, source: 'live', models });
    } catch (err) {
      fallback(err instanceof Error ? err.message : 'fetch failed');
    }
  };
}
