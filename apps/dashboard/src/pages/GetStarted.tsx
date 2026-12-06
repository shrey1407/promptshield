import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { MetaInfo } from '../lib/types';
import { Badge, Card, PageHeader, StateBlock } from '../components/ui';
import { Icon } from '../components/icons';

export function GetStarted() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta() });

  return (
    <>
      <PageHeader
        title="Get Started"
        subtitle="One endpoint in front of every LLM — with caching, cost metering, routing, security, and governance built in."
      />

      {meta.isError && (
        <Card>
          <StateBlock
            tone="error"
            label={`Can't reach the gateway: ${errorMessage(meta.error)}. Make sure it's running (pnpm dev starts it locally).`}
          />
        </Card>
      )}

      {meta.data && (
        <div className="space-y-4">
          <FirstRequest meta={meta.data} />
          <Features meta={meta.data} />
          <Providers meta={meta.data} />
          <NextSteps />
        </div>
      )}
    </>
  );
}

function FirstRequest({ meta }: { meta: MetaInfo }) {
  const provider = meta.providers.find((p) => p.configured)?.name ?? meta.defaultProvider;
  // Same origin as the dashboard: the Vite proxy in dev, nginx in front of the gateway in prod.
  const curl = `curl -X POST ${window.location.origin}/v1/chat \\
  -H "Authorization: Bearer psk_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "provider": "${provider}",
    "model": "<model-id>",
    "messages": [{ "role": "user", "content": "Hello!" }]
  }'`;
  return (
    <Card title="Send your first request">
      <p className="mb-3 text-sm text-ink-2">
        Point any app at{' '}
        <code className="rounded bg-surface-hover px-1.5 py-0.5 text-xs text-ink">
          POST /v1/chat
        </code>{' '}
        instead of the provider directly. Same shape across all {meta.providers.length} providers.
        Create a key on the{' '}
        <Link to="/keys" className="text-accent hover:underline">
          API Keys
        </Link>{' '}
        page, or try it now in the{' '}
        <Link to="/playground" className="text-accent hover:underline">
          Playground
        </Link>
        .
      </p>
      <pre className="overflow-x-auto rounded-lg border border-line bg-surface-raised p-3.5 text-[12px] leading-relaxed text-ink-2">
        {curl}
      </pre>
    </Card>
  );
}

function Features({ meta }: { meta: MetaInfo }) {
  const f = meta.features;
  const items: Array<{ icon: string; title: string; on: boolean; detail: string }> = [
    {
      icon: 'usage',
      title: 'Cost metering',
      on: true,
      detail: 'Every request priced in micro-units, rolled up by provider, project, user & model.',
    },
    {
      icon: 'cost',
      title: 'Response cache',
      on: f.cache.enabled,
      detail: f.cache.enabled
        ? `${f.cache.scope} scope · TTL ${f.cache.ttlSeconds}s${f.cache.semantic ? ' · semantic' : ''}`
        : 'disabled',
    },
    {
      icon: 'security',
      title: 'Security scanning',
      on: f.security.enabled,
      detail: f.security.enabled
        ? `on violation: ${f.security.onViolation} · ${injectionHandling(f.security.onViolation)}`
        : 'disabled',
    },
    {
      icon: 'health',
      title: 'Smart routing',
      on: true,
      detail: `default: ${f.routing.strategy} · retry ${f.routing.retryMax} · cheapest/fastest/fallback available`,
    },
    {
      icon: 'alerts',
      title: 'Rate limiting',
      on: true,
      detail: `${f.rateLimit.rpm} rpm data plane · ${f.rateLimit.apiRpm} rpm control plane`,
    },
    {
      icon: 'budgets',
      title: 'Budgets & alerts',
      on: true,
      detail: 'Reserve-then-settle spend caps with warn/block + threshold alerts.',
    },
    {
      icon: 'settings',
      title: 'Auth',
      on: true,
      detail: `strategy: ${f.auth.strategy} (api-key / jwt / both)`,
    },
    {
      icon: 'labs',
      title: 'AI-native',
      on: true,
      detail: 'Prompt A/B templates, workflows, eval scorecards, prompt analysis.',
    },
  ];
  return (
    <Card title="What the gateway is doing right now">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {items.map((it) => (
          <div key={it.title} className="rounded-lg border border-line bg-surface-raised p-3.5">
            <div className="mb-1.5 flex items-center justify-between">
              <Icon name={it.icon} className="text-accent" />
              <Badge tone={it.on ? 'good' : 'neutral'} dot={false}>
                {it.on ? 'on' : 'off'}
              </Badge>
            </div>
            <div className="text-sm font-medium text-ink">{it.title}</div>
            <div className="mt-1 text-xs leading-relaxed text-ink-3">{it.detail}</div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-ink-3">
        <span className="uppercase tracking-wide">Backends:</span>
        <Badge tone="neutral" dot={false}>
          storage: {meta.backends.storage}
        </Badge>
        <Badge tone="neutral" dot={false}>
          cache: {meta.backends.cache}
        </Badge>
        <Badge tone="neutral" dot={false}>
          bus: {meta.backends.eventBus}
        </Badge>
        <Badge tone="neutral" dot={false}>
          role: {meta.backends.role}
        </Badge>
      </div>
    </Card>
  );
}

/** Injection is blocked in redact and block modes; log mode only records it. */
function injectionHandling(onViolation: string): string {
  return onViolation === 'log' ? 'injection recorded, not blocked (log mode)' : 'injection blocked';
}

function Providers({ meta }: { meta: MetaInfo }) {
  const configured = meta.providers.filter((p) => p.configured);
  const missing = meta.providers.filter((p) => !p.configured);
  return (
    <Card title={`Providers · ${configured.length}/${meta.providers.length} ready`}>
      <div className="flex flex-wrap gap-2">
        {configured.map((p) => (
          <span
            key={p.name}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"
            style={{
              borderColor: 'rgba(12,163,12,0.35)',
              background: 'rgba(12,163,12,0.08)',
              color: '#4ade80',
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-good" />
            {p.name}
            {p.local && <span className="text-[10px] uppercase text-ink-3">local</span>}
            {p.capabilities.stream && (
              <span className="text-xs text-accent" title="streaming">
                ⚡
              </span>
            )}
            {p.capabilities.embeddings && (
              <span className="text-xs" style={{ color: '#9085e9' }} title="embeddings">
                ⋯
              </span>
            )}
          </span>
        ))}
      </div>
      {missing.length > 0 && (
        <>
          <div className="mb-2 mt-4 text-xs text-ink-3">
            Add a key in <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">.env</code>{' '}
            to enable:
          </div>
          <div className="flex flex-wrap gap-2">
            {missing.map((p) => (
              <span
                key={p.name}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-raised px-3 py-1.5 text-sm text-ink-3"
                title={`${p.name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`}
              >
                {p.name}
                <span className="font-mono text-[10px] text-ink-3/70">
                  {p.name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY
                </span>
              </span>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function NextSteps() {
  const steps: Array<{ to: string; icon: string; title: string; body: string }> = [
    {
      to: '/playground',
      icon: 'playground',
      title: 'Open the Playground',
      body: 'Send a live request and watch cache, cost & routing.',
    },
    {
      to: '/models',
      icon: 'models',
      title: 'Browse models',
      body: 'Every model + context window + pricing across providers.',
    },
    {
      to: '/health',
      icon: 'health',
      title: 'Check provider health',
      body: 'Live availability, latency & credit balances.',
    },
    {
      to: '/logs',
      icon: 'logs',
      title: 'Inspect the logs',
      body: 'Every request with status, tokens, cost & latency.',
    },
  ];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {steps.map((s) => (
        <Link
          key={s.to}
          to={s.to}
          className="card group flex flex-col gap-2 p-4 transition hover:bg-surface-hover"
        >
          <Icon name={s.icon} className="text-accent" />
          <div className="text-sm font-medium text-ink group-hover:text-ink">{s.title}</div>
          <div className="text-xs leading-relaxed text-ink-3">{s.body}</div>
        </Link>
      ))}
    </div>
  );
}
