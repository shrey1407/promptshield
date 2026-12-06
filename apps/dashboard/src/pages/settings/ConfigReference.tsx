import type { MetaInfo } from '../../lib/types';
import { Badge, Card } from '../../components/ui';

type Row = { label: string; value: string; on?: boolean; env: string; desc: string };

export function ConfigReference({ meta }: { meta: MetaInfo }) {
  const f = meta.features;
  const groups: Array<{ title: string; rows: Row[] }> = [
    {
      title: 'Backends',
      rows: [
        {
          label: 'Storage',
          value: meta.backends.storage,
          env: 'STORAGE',
          desc: 'System of record: memory or mongo.',
        },
        {
          label: 'Cache / limits',
          value: meta.backends.cache,
          env: 'CACHE',
          desc: 'Cache, rate-limit & spend counters: memory or redis.',
        },
        {
          label: 'Event bus',
          value: meta.backends.eventBus,
          env: 'EVENT_BUS',
          desc: 'In-proc memory, or durable Redis Streams.',
        },
        {
          label: 'Process role',
          value: meta.backends.role,
          env: 'ROLE',
          desc: 'all · gateway · worker (split needs redis bus).',
        },
        {
          label: 'Default provider',
          value: meta.defaultProvider,
          env: 'DEFAULT_PROVIDER',
          desc: 'Used when a request omits `provider`.',
        },
      ],
    },
    {
      title: 'Caching',
      rows: [
        {
          label: 'Enabled',
          value: f.cache.enabled ? 'on' : 'off',
          on: f.cache.enabled,
          env: 'CACHE_ENABLED',
          desc: 'Serve identical deterministic requests from cache.',
        },
        {
          label: 'Scope',
          value: f.cache.scope,
          env: 'CACHE_SCOPE',
          desc: 'global · org · project — cache isolation boundary.',
        },
        {
          label: 'TTL',
          value: `${f.cache.ttlSeconds}s`,
          env: 'CACHE_TTL_SECONDS',
          desc: 'How long a cached response stays fresh.',
        },
        {
          label: 'Semantic',
          value: f.cache.semantic ? 'on' : 'off',
          on: f.cache.semantic,
          env: 'CACHE_SEMANTIC',
          desc: 'Embedding-similarity cache on exact miss.',
        },
      ],
    },
    {
      title: 'Security',
      rows: [
        {
          label: 'Enabled',
          value: f.security.enabled ? 'on' : 'off',
          on: f.security.enabled,
          env: 'SECURITY_ENABLED',
          desc: 'Scan prompts for PII, secrets & injection.',
        },
        {
          label: 'On violation',
          value: f.security.onViolation,
          env: 'SECURITY_ON_VIOLATION',
          desc: 'log · redact · block. Injection is blocked in redact and block modes; log mode only records it.',
        },
        {
          label: 'Scan responses',
          value: f.security.scanResponses ? 'on' : 'off',
          on: f.security.scanResponses,
          env: 'SECURITY_SCAN_RESPONSES',
          desc: 'Redact secrets/PII the model echoes back (non-streaming).',
        },
        {
          label: 'Store sample',
          value: f.security.storeSample ? 'on' : 'off',
          on: f.security.storeSample,
          env: 'SECURITY_STORE_SAMPLE',
          desc: 'Keep a redacted sample of blocked prompts (Security page).',
        },
        {
          label: 'Advanced injection check',
          value: f.security.injectionLlm
            ? `on · ${f.security.injectionBackend === 'http' ? 'classifier' : 'llm-judge'}`
            : 'off',
          on: f.security.injectionLlm,
          env: 'SECURITY_INJECTION_LLM',
          desc: `2nd-pass ${f.security.injectionBackend === 'http' ? 'model classifier (Prompt Guard/Lakera, low latency)' : 'LLM-as-judge'} for obfuscated injections. Toggle live in Runtime policy.`,
        },
        {
          label: 'Multilingual PII (NER)',
          value: f.security.piiNer
            ? 'on'
            : f.security.piiNerWired
              ? 'off · ready'
              : 'off · no sidecar',
          on: f.security.piiNer,
          env: 'SECURITY_PII_NER',
          desc: 'NER model for addresses/orgs/locations across languages (needs pii-guard sidecar). Toggle live in Runtime policy.',
        },
        {
          label: 'Exhaustive secret scan',
          value: f.security.secretsScanner
            ? 'on'
            : f.security.secretsScannerWired
              ? 'off · ready'
              : 'off · no sidecar',
          on: f.security.secretsScanner,
          env: 'SECURITY_SECRETS',
          desc: 'Gitleaks sidecar (150+ rules) for the long tail of secret formats. Toggle live in Runtime policy.',
        },
        {
          label: 'Cross-layer fusion',
          value: f.security.fusion ? 'on' : 'off',
          on: f.security.fusion,
          env: 'SECURITY_FUSION',
          desc: 'Calibrated multi-signal risk scoring across all detectors (fewer false pos/neg). Toggle live in Runtime policy.',
        },
      ],
    },
    {
      title: 'Routing & resilience',
      rows: [
        {
          label: 'Default strategy',
          value: f.routing.strategy,
          env: 'DEFAULT_ROUTING_STRATEGY',
          desc: 'explicit · cheapest · fastest · fallback · balanced.',
        },
        {
          label: 'Max retries',
          value: String(f.routing.retryMax),
          env: 'RETRY_MAX',
          desc: 'Per-candidate retries on retryable errors.',
        },
      ],
    },
    {
      title: 'Rate limits',
      rows: [
        {
          label: 'Data plane',
          value: `${f.rateLimit.rpm} rpm`,
          env: 'RATE_LIMIT_RPM',
          desc: 'Per-key limit on /v1/* (chat, embeddings…).',
        },
        {
          label: 'Control plane',
          value: `${f.rateLimit.apiRpm} rpm`,
          env: 'API_RATE_LIMIT_RPM',
          desc: 'Per-key limit on /api/* (dashboard).',
        },
      ],
    },
    {
      title: 'Auth & logging',
      rows: [
        {
          label: 'Auth strategy',
          value: f.auth.strategy,
          env: 'AUTH_STRATEGY',
          desc: 'apikey · jwt · both (SSO/OIDC seam).',
        },
        {
          label: 'Log prompts',
          value: f.logging.prompts ? 'on' : 'off',
          on: f.logging.prompts,
          env: 'LOG_PROMPTS',
          desc: 'Store prompt + response on the Logs page.',
        },
        {
          label: 'Prompt cap',
          value: `${f.logging.maxChars} chars`,
          env: 'LOG_PROMPTS_MAX_CHARS',
          desc: 'Truncation cap per stored message/response.',
        },
      ],
    },
  ];

  return (
    <Card title="Gateway configuration">
      <p className="mb-4 text-sm text-ink-2">
        Read-only snapshot of what the gateway is running now (
        <code className="rounded bg-surface-hover px-1 py-0.5 text-xs text-ink">GET /api/meta</code>
        ). These are set via environment variables — edit{' '}
        <code className="rounded bg-surface-hover px-1 py-0.5 text-xs text-ink">.env</code> and
        restart the gateway to change them.
      </p>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {groups.map((g) => (
          <div key={g.title}>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-3">
              {g.title}
            </div>
            <div className="space-y-1.5">
              {g.rows.map((r) => (
                <div
                  key={r.env}
                  className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-raised px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm text-ink">{r.label}</div>
                    <div className="text-xs text-ink-3">{r.desc}</div>
                    <code className="mt-0.5 inline-block font-mono text-[10.5px] text-ink-3/80">
                      {r.env}
                    </code>
                  </div>
                  <div className="shrink-0">
                    {r.on === undefined ? (
                      <span className="tnum rounded bg-surface-hover px-2 py-0.5 text-xs text-ink">
                        {r.value}
                      </span>
                    ) : (
                      <Badge tone={r.on ? 'good' : 'neutral'} dot={false}>
                        {r.value}
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
