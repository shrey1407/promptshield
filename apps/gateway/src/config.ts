/**
 * Typed, schema-validated configuration. Fails fast at boot on invalid/missing values
 * (docs/16-edge-cases.md §config) — never starts half-configured.
 */
import { z } from 'zod';

const boolFromString = (def: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .default(def)
    .transform((v) => (typeof v === 'boolean' ? v : v.toLowerCase() !== 'false'));

/** Treat `VAR=` (empty, e.g. copied from .env.example) the same as unset. */
const emptyAsUnset = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

/** Dashboard-admin password seeded when DASHBOARD_ADMIN_PASSWORD is unset (dev only). */
export const DEFAULT_ADMIN_PASSWORD = 'admin';

/** The public dev API key (owner role) auto-seeded in memory mode — documented in the README. */
export const DEFAULT_DEV_KEY = 'psk_dev_local';

/**
 * A JWT signing secret must be long and random. Rejects short values and the placeholders that
 * end up in real deployments (`change-me`, `example`, …) — a guessable HS256 secret lets anyone
 * mint an owner session.
 */
export function isStrongSecret(secret: string): boolean {
  return (
    secret.length >= 32 &&
    !/change[-_ ]?me|example|placeholder|your[-_ ]?(?:jwt[-_ ]?)?secret/i.test(secret)
  );
}

/** True when the admin password is the dev default or too short to expose to a network. */
export function isWeakAdminPassword(password: string): boolean {
  return password === DEFAULT_ADMIN_PASSWORD || password.length < 8;
}

const schema = z
  .object({
    // `production` turns on secure-by-default boot checks (the Docker image sets it).
    NODE_ENV: z.string().default('development'),
    PORT: z.coerce.number().int().positive().default(8080),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    DEFAULT_PROVIDER: z.string().default('mock'),

    STORAGE: z.enum(['memory', 'mongo']).default('memory'),
    CACHE: z.enum(['memory', 'redis']).default('memory'),
    EVENT_BUS: z.enum(['memory', 'redis']).default('memory'),

    // Process role (Phase 4). 'all' = http + workers in one process (default).
    ROLE: z.enum(['all', 'gateway', 'worker']).default('all'),

    MONGO_URI: z.string().default('mongodb://localhost:27017'),
    MONGO_DB: z.string().default('promptshield'),
    REDIS_URL: z.string().default('redis://localhost:6379'),

    PROMPTSHIELD_DEV_KEY: z.string().default(DEFAULT_DEV_KEY),

    PROVIDER_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),

    // Default policy (overridable per org/project via stored policies).
    RATE_LIMIT_RPM: z.coerce.number().int().positive().default(100),
    CACHE_ENABLED: boolFromString(true),
    CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().default(3600),
    CACHE_SCOPE: z.enum(['global', 'org', 'project']).default('project'),
    CACHE_SEMANTIC: boolFromString(false),
    CACHE_SEMANTIC_THRESHOLD: z.coerce.number().min(0).max(1).default(0.95),

    // Routing + resilience (Phase 5).
    DEFAULT_ROUTING_STRATEGY: z
      .enum(['explicit', 'cheapest', 'fastest', 'fallback', 'balanced'])
      .default('explicit'),
    RETRY_MAX: z.coerce.number().int().nonnegative().default(2),
    // Default completion cap applied when a request omits max_tokens. Without a cap, some providers
    // (e.g. OpenRouter) reserve the model's FULL max output (tens of thousands of tokens) and reject
    // the request if your account can't afford it. A sane default prevents that + bounds cost. 0 = no
    // default (pass through, provider decides).
    DEFAULT_MAX_TOKENS: z.coerce.number().int().nonnegative().default(4096),

    // Auth strategy (Phase 5). 'both' (default) accepts psk_ API keys AND dashboard-login JWTs.
    // 'apikey' = API keys only (locks out session tokens on every plane, incl. the dashboard).
    // 'jwt' = JWT only.
    AUTH_STRATEGY: z.enum(['apikey', 'jwt', 'both']).default('both'),
    // HS256 secret for dashboard session tokens. Unset → an ephemeral random secret per process
    // (see container.ts). When set it must be strong: ≥32 chars, not a placeholder.
    JWT_SECRET: z.preprocess(
      emptyAsUnset,
      z
        .string()
        .refine(
          isStrongSecret,
          'must be at least 32 random characters, not a placeholder — generate one with `openssl rand -hex 32`',
        )
        .optional(),
    ),

    // Dashboard login (human/operator plane). An admin user is seeded so login works out of the
    // box; its password is (re)set from DASHBOARD_ADMIN_PASSWORD on every boot. The dev default
    // `admin` is refused when NODE_ENV=production (see superRefine below).
    DASHBOARD_ADMIN_EMAIL: z.string().default('admin@promptshield.local'),
    DASHBOARD_ADMIN_PASSWORD: z.preprocess(
      emptyAsUnset,
      z.string().default(DEFAULT_ADMIN_PASSWORD),
    ),
    SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),

    // Security (Phase 3).
    SECURITY_ENABLED: boolFromString(true),
    SECURITY_ON_VIOLATION: z.enum(['log', 'redact', 'block']).default('redact'),
    SECURITY_SCAN_RESPONSES: boolFromString(false),
    // Store a redacted sample of the offending prompt on security events (secrets/PII masked,
    // injection text kept visible so you can see the attack). Default on — it powers the feed.
    SECURITY_STORE_SAMPLE: boolFromString(true),

    // Advanced injection detection — a second pass that runs (when the regex heuristic is clean)
    // to catch obfuscated/novel injections. Enable per request via the runtime policy
    // (security.injectionLlm) or the SECURITY_INJECTION_LLM default below. Two backends:
    //   • HTTP classifier (LOW LATENCY, recommended): set SECURITY_INJECTION_URL to a Prompt Guard /
    //     Lakera / your own classifier endpoint. A classifier returns a score in ~10–150ms.
    //   • LLM-as-judge (fallback): if no URL, uses an already-configured chat provider (higher
    //     latency, generates tokens).
    SECURITY_INJECTION_LLM: boolFromString(false), // the default value of the runtime toggle
    SECURITY_INJECTION_PROVIDER: z.string().optional(), // LLM-judge backend: provider
    SECURITY_INJECTION_MODEL: z.string().optional(), // LLM-judge backend: model
    SECURITY_INJECTION_URL: z.string().optional(), // HTTP classifier backend: endpoint URL
    SECURITY_INJECTION_API_KEY: z.string().optional(), // HTTP classifier: Bearer key (if required)
    SECURITY_INJECTION_INPUT_KEY: z.string().default('input'), // request body key ('inputs' for HF)
    SECURITY_INJECTION_THRESHOLD: z.coerce.number().min(0).max(1).default(0.5),

    // Multilingual free-form PII (names/addresses/orgs across languages) via a NER model sidecar
    // (docker/pii-guard). Regex covers structured IDs + secrets; this covers the rest. Opt-in.
    SECURITY_PII_NER: boolFromString(false), // default value of the runtime toggle
    SECURITY_PII_NER_URL: z.string().optional(), // NER sidecar endpoint (POST {text} → entity spans)
    SECURITY_PII_NER_API_KEY: z.string().optional(),
    SECURITY_PII_NER_THRESHOLD: z.coerce.number().min(0).max(1).default(0.5),

    // Exhaustive secret scanning via a Gitleaks sidecar (docker/secrets-guard) — the long tail of
    // token formats our built-in regex doesn't cover. Opt-in.
    SECURITY_SECRETS: boolFromString(false), // default value of the runtime toggle
    SECURITY_SECRETS_URL: z.string().optional(), // scanner endpoint (POST {text} → {findings:[...]})
    SECURITY_SECRETS_API_KEY: z.string().optional(),

    // Cross-layer signal fusion — combine regex + NER + secrets + injection confidences into one
    // calibrated risk per region and decide by threshold (fewer false pos/neg). Runtime toggle default.
    SECURITY_FUSION: boolFromString(false),
    SECURITY_FUSION_REDACT_THRESHOLD: z.coerce.number().min(0).max(1).default(0.5),
    SECURITY_FUSION_BLOCK_THRESHOLD: z.coerce.number().min(0).max(1).default(0.8),
    // Adaptive thresholds — a per-(org,category) feedback loop that nudges the redact threshold from
    // operator ✅/❌ labels on the Security page (raise on a false positive, lower on a missed real
    // one), bounded + precision-floored per category. Requires SECURITY_FUSION=true; OFF ⇒ the static
    // thresholds above. Learning rate + how many labels before the learned value overrides the default.
    SECURITY_FUSION_ADAPTIVE: boolFromString(false),
    SECURITY_FUSION_ADAPTIVE_ETA: z.coerce.number().min(0).max(1).default(0.1),
    SECURITY_FUSION_ADAPTIVE_WARMUP: z.coerce.number().int().min(0).default(5),

    // Observability: capture request prompt + response on the request log (Sentry-style). OFF by
    // default — this stores prompt content, so enable it only where that's acceptable. When on,
    // stored prompts reflect any security redaction that already ran.
    LOG_PROMPTS: boolFromString(false),
    LOG_PROMPTS_MAX_CHARS: z.coerce.number().int().positive().default(2000),

    // Alerting (Phase 3).
    ALERT_WEBHOOK_URL: z.string().optional(),

    // Phase 4 — hardening, health, billing, credentials.
    API_RATE_LIMIT_RPM: z.coerce.number().int().positive().default(600),
    // Express `trust proxy` (see parseTrustProxy in http/app.ts): "false", a hop count, or proxy
    // IPs/CIDRs. Set it behind nginx/an ingress so client IPs (login throttling) aren't the proxy's.
    TRUST_PROXY: z.string().default('false'),
    HEALTH_PROBE_ENABLED: boolFromString(true),
    HEALTH_PROBE_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
    BILLING_LOW_CREDIT_USD: z.coerce.number().nonnegative().default(5),
    CREDENTIAL_SOURCE: z.enum(['env', 'file']).default('env'),
    CREDENTIALS_FILE: z.string().optional(),
  })
  .superRefine((c, ctx) => {
    // Secure by default in production: never expose a well-known owner password. Workers don't
    // serve HTTP or seed the admin, so they don't need it.
    if (
      c.NODE_ENV === 'production' &&
      c.ROLE !== 'worker' &&
      isWeakAdminPassword(c.DASHBOARD_ADMIN_PASSWORD)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DASHBOARD_ADMIN_PASSWORD'],
        message: `must be set to a non-default password of at least 8 characters when NODE_ENV=production`,
      });
    }
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return parsed.data;
}
