import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { EffectivePolicy, MetaInfo, UserItem } from '../lib/types';
import { Badge, Card, PageHeader, StateBlock } from '../components/ui';
import { useAuth } from '../components/AuthGate';

export function Settings() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta() });
  const { user, logout } = useAuth();

  return (
    <>
      <PageHeader title="Settings" subtitle="Connect your app, and inspect the gateway's active configuration" />

      <div className="space-y-4">
        <Card title="Account">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-ink-2">
              Signed in as <span className="font-medium text-ink">{user.email}</span>{' '}
              <Badge tone="info" dot={false}>{user.role}</Badge>
              <span className="ml-2 text-xs text-ink-3">You authenticate the dashboard by logging in — no key to paste. Apps use their own keys from <Link to="/keys" className="text-accent hover:underline">API Keys</Link>.</span>
            </div>
            <button onClick={logout} className="btn">Sign out</button>
          </div>
        </Card>

        {(user.role === 'owner' || user.role === 'admin') && <Team />}

        <Connect meta={meta.data} />

        {meta.isError && (
          <Card><StateBlock tone="error" label={`Can't reach the gateway: ${(meta.error as Error).message}`} /></Card>
        )}
        <RuntimePolicy />

        {meta.data && (
          <>
            <ConfigReference meta={meta.data} />
            <Providers meta={meta.data} />
          </>
        )}
      </div>
    </>
  );
}

function Connect({ meta }: { meta?: MetaInfo }) {
  // Prefer a real, credentialed provider for the example (not mock/local).
  const provider =
    (meta?.providers.find((p) => p.name === meta.defaultProvider && p.configured && !p.local)?.name) ??
    meta?.providers.find((p) => p.configured && !p.local)?.name ??
    meta?.defaultProvider ??
    'deepseek';
  const curl = `curl -X POST http://localhost:8080/v1/chat \\
  -H "Authorization: Bearer psk_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "provider": "${provider}", "model": "<model-id>",
        "messages": [{ "role": "user", "content": "Hello!" }] }'`;
  const sdk = `import { PromptShield } from '@promptshield/sdk';

const ai = new PromptShield({
  baseUrl: 'http://localhost:8080',
  apiKey: 'psk_YOUR_KEY',          // create one on the API Keys page
});

const res = await ai.chat({
  provider: '${provider}',
  model: '<model-id>',
  messages: [{ role: 'user', content: 'Hello!' }],
});
console.log(res.message.content, res.cost, res.cache.hit);`;
  return (
    <Card title="Connect your app">
      <p className="mb-3 text-sm text-ink-2">
        Point your app at PromptShield instead of the provider. Create a key on the{' '}
        <Link to="/keys" className="text-accent hover:underline">API Keys</Link> page and send it as the Bearer token —
        provider keys stay server-side in the gateway's env. Same request shape for every provider. Try it in the{' '}
        <Link to="/playground" className="text-accent hover:underline">Playground</Link>.
      </p>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-ink-3">cURL</div>
          <pre className="overflow-x-auto rounded-lg border border-line bg-surface-raised p-3 text-[11.5px] leading-relaxed text-ink-2">{curl}</pre>
        </div>
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-ink-3">TypeScript SDK</div>
          <pre className="overflow-x-auto rounded-lg border border-line bg-surface-raised p-3 text-[11.5px] leading-relaxed text-ink-2">{sdk}</pre>
        </div>
      </div>
    </Card>
  );
}

const USER_ROLES = ['viewer', 'member', 'admin', 'owner'] as const;

function Team() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.listUsers() });

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<(typeof USER_ROLES)[number]>('member');

  const create = useMutation({
    mutationFn: () => api.createUser({ email, password, role }),
    onSuccess: () => {
      setEmail('');
      setPassword('');
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });

  const rows: UserItem[] = users.data ?? [];

  return (
    <Card title="Team — dashboard users">
      <p className="mb-4 text-sm text-ink-2">
        People who can log into this dashboard. Admins add teammates here (no open sign-up on an infra gateway).
        A user’s role can’t exceed yours.
      </p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="teammate@company.com" className="field" />
            <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" placeholder="temp password (≥6)" className="field" />
          </div>
          <div className="flex items-center gap-2">
            <select value={role} onChange={(e) => setRole(e.target.value as (typeof USER_ROLES)[number])} className="field">
              {USER_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button
              onClick={() => create.mutate()}
              disabled={!email.includes('@') || password.length < 6 || create.isPending}
              className="btn-primary disabled:opacity-50"
            >
              {create.isPending ? 'Adding…' : 'Add user'}
            </button>
          </div>
          {create.isError && <div className="text-xs text-serious">{(create.error as Error).message}</div>}
        </div>

        <div>
          {users.isError && <StateBlock tone="error" label={(users.error as Error).message} />}
          {rows.length === 0 && !users.isError && <StateBlock label={users.isLoading ? 'Loading…' : 'No users.'} />}
          {rows.length > 0 && (
            <div className="space-y-1.5">
              {rows.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface-raised px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm text-ink">{u.email}{u.id === user.id && <span className="ml-1 text-[10px] text-ink-3">(you)</span>}</div>
                    <div className="text-[10px] uppercase tracking-wide text-ink-3">{u.role}</div>
                  </div>
                  {u.id !== user.id && (
                    <button
                      onClick={() => { if (confirm(`Remove ${u.email}? They can no longer sign in.`)) remove.mutate(u.id); }}
                      disabled={remove.isPending}
                      className="text-xs text-serious hover:underline disabled:opacity-50"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function RuntimePolicy() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const canEdit = user.role === 'admin' || user.role === 'owner';
  const policy = useQuery({ queryKey: ['policy'], queryFn: () => api.getPolicy() });
  const [draft, setDraft] = useState<EffectivePolicy | null>(null);
  const [savedAt, setSavedAt] = useState(false);

  // Seed the editable draft once the policy loads (and after a save re-fetch).
  useEffect(() => {
    if (policy.data) setDraft(policy.data);
  }, [policy.data]);

  const save = useMutation({
    mutationFn: (p: EffectivePolicy) =>
      api.updatePolicy({
        rateLimit: { requestsPerMin: p.rateLimit.requestsPerMin },
        cache: { enabled: p.cache.enabled, ttlSeconds: p.cache.ttlSeconds, scope: p.cache.scope, semantic: p.cache.semantic },
        security: { enabled: p.security.enabled, onViolation: p.security.onViolation, scanResponses: p.security.scanResponses, injectionLlm: p.security.injectionLlm, piiNer: p.security.piiNer, secretsScanner: p.security.secretsScanner, fusion: p.security.fusion },
      }),
    onSuccess: (fresh) => {
      setDraft(fresh);
      qc.setQueryData(['policy'], fresh);
      setSavedAt(true);
      setTimeout(() => setSavedAt(false), 2000);
    },
    onError: (e) => alert(`Couldn't save policy: ${(e as Error).message}`),
  });

  if (policy.isError) {
    return <Card title="Runtime policy"><StateBlock tone="error" label={(policy.error as Error).message} /></Card>;
  }
  if (!draft) {
    return <Card title="Runtime policy"><StateBlock label="Loading…" /></Card>;
  }

  const set = (patch: Partial<EffectivePolicy>) => setDraft({ ...draft, ...patch });

  return (
    <Card
      title={canEdit ? 'Runtime policy (editable)' : 'Runtime policy (read-only — requires admin)'}
      action={
        canEdit ? (
          <div className="flex items-center gap-2">
            {savedAt && <span className="text-xs" style={{ color: '#4ade80' }}>Saved · live in ~30s</span>}
            <button onClick={() => save.mutate(draft)} disabled={save.isPending} className="btn-primary disabled:opacity-50">
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
          </div>
        ) : (
          <span className="text-xs text-ink-3">view-only</span>
        )
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        Tune limits, caching, and security <strong>without a restart</strong>. Saved as an org-level overlay that
        overrides the env defaults below; changes apply to all keys within ~30s. (Backends & auth stay env-only.)
      </p>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        <div className="space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">Rate limit</div>
          <NumberField label="Requests / min" value={draft.rateLimit.requestsPerMin} min={1}
            onChange={(v) => set({ rateLimit: { requestsPerMin: v } })} />
        </div>

        <div className="space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">Caching</div>
          <ToggleField label="Enabled" value={draft.cache.enabled} onChange={(v) => set({ cache: { ...draft.cache, enabled: v } })} />
          <NumberField label="TTL (seconds)" value={draft.cache.ttlSeconds} min={0}
            onChange={(v) => set({ cache: { ...draft.cache, ttlSeconds: v } })} />
          <SelectField label="Scope" value={draft.cache.scope} options={['global', 'org', 'project']}
            onChange={(v) => set({ cache: { ...draft.cache, scope: v as EffectivePolicy['cache']['scope'] } })} />
          <ToggleField label="Semantic" value={draft.cache.semantic} onChange={(v) => set({ cache: { ...draft.cache, semantic: v } })} />
        </div>

        <div className="space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">Security</div>
          <ToggleField label="Enabled" value={draft.security.enabled} onChange={(v) => set({ security: { ...draft.security, enabled: v } })} />
          <SelectField label="On violation" value={draft.security.onViolation} options={['log', 'redact', 'block']}
            onChange={(v) => set({ security: { ...draft.security, onViolation: v as EffectivePolicy['security']['onViolation'] } })} />
          <ToggleField label="Scan responses" value={draft.security.scanResponses} onChange={(v) => set({ security: { ...draft.security, scanResponses: v } })} />
          <p className="text-[10px] leading-snug text-ink-3">Redact secrets/PII the model echoes back (non-streaming responses).</p>
          <ToggleField label="Advanced injection check" value={draft.security.injectionLlm} onChange={(v) => set({ security: { ...draft.security, injectionLlm: v } })} />
          <p className="text-[10px] leading-snug text-ink-3">Model 2nd pass for obfuscated injections (Prompt Guard / Lakera classifier if configured, else LLM-judge). One call per request.</p>
          <ToggleField label="Multilingual PII (NER)" value={draft.security.piiNer} onChange={(v) => set({ security: { ...draft.security, piiNer: v } })} />
          <p className="text-[10px] leading-snug text-ink-3">NER model detects addresses/orgs/locations across languages (needs the pii-guard sidecar). Regex already covers IDs + secrets.</p>
          <ToggleField label="Exhaustive secret scan" value={draft.security.secretsScanner} onChange={(v) => set({ security: { ...draft.security, secretsScanner: v } })} />
          <p className="text-[10px] leading-snug text-ink-3">Gitleaks sidecar (150+ rules) for the long tail of token formats beyond the built-in regex.</p>
          <ToggleField label="Cross-layer fusion" value={draft.security.fusion} onChange={(v) => set({ security: { ...draft.security, fusion: v } })} />
          <p className="text-[10px] leading-snug text-ink-3">Fuse regex + NER + secrets + injection confidences into one calibrated risk per span → fewer false positives/negatives.</p>
        </div>
      </div>
      {save.isError && <div className="mt-3 text-xs text-serious">{(save.error as Error).message}</div>}
    </Card>
  );
}

function NumberField({ label, value, onChange, min }: { label: string; value: number; onChange: (v: number) => void; min?: number }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-ink-3">{label}</span>
      <input type="number" min={min} value={value} onChange={(e) => onChange(Number(e.target.value))} className="field w-full" />
    </label>
  );
}
function SelectField({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-ink-3">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="field w-full">
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  );
}
function ToggleField({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 text-sm text-ink-2">
      <span>{label}</span>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

type Row = { label: string; value: string; on?: boolean; env: string; desc: string };

function ConfigReference({ meta }: { meta: MetaInfo }) {
  const f = meta.features;
  const groups: Array<{ title: string; rows: Row[] }> = [
    {
      title: 'Backends',
      rows: [
        { label: 'Storage', value: meta.backends.storage, env: 'STORAGE', desc: 'System of record: memory or mongo.' },
        { label: 'Cache / limits', value: meta.backends.cache, env: 'CACHE', desc: 'Cache, rate-limit & spend counters: memory or redis.' },
        { label: 'Event bus', value: meta.backends.eventBus, env: 'EVENT_BUS', desc: 'In-proc memory, or durable Redis Streams.' },
        { label: 'Process role', value: meta.backends.role, env: 'ROLE', desc: 'all · gateway · worker (split needs redis bus).' },
        { label: 'Default provider', value: meta.defaultProvider, env: 'DEFAULT_PROVIDER', desc: 'Used when a request omits `provider`.' },
      ],
    },
    {
      title: 'Caching',
      rows: [
        { label: 'Enabled', value: f.cache.enabled ? 'on' : 'off', on: f.cache.enabled, env: 'CACHE_ENABLED', desc: 'Serve identical deterministic requests from cache.' },
        { label: 'Scope', value: f.cache.scope, env: 'CACHE_SCOPE', desc: 'global · org · project — cache isolation boundary.' },
        { label: 'TTL', value: `${f.cache.ttlSeconds}s`, env: 'CACHE_TTL_SECONDS', desc: 'How long a cached response stays fresh.' },
        { label: 'Semantic', value: f.cache.semantic ? 'on' : 'off', on: f.cache.semantic, env: 'CACHE_SEMANTIC', desc: 'Embedding-similarity cache on exact miss.' },
      ],
    },
    {
      title: 'Security',
      rows: [
        { label: 'Enabled', value: f.security.enabled ? 'on' : 'off', on: f.security.enabled, env: 'SECURITY_ENABLED', desc: 'Scan prompts for PII, secrets & injection.' },
        { label: 'On violation', value: f.security.onViolation, env: 'SECURITY_ON_VIOLATION', desc: 'log · redact · block (injection always blocks).' },
        { label: 'Scan responses', value: f.security.scanResponses ? 'on' : 'off', on: f.security.scanResponses, env: 'SECURITY_SCAN_RESPONSES', desc: 'Redact secrets/PII the model echoes back (non-streaming).' },
        { label: 'Store sample', value: f.security.storeSample ? 'on' : 'off', on: f.security.storeSample, env: 'SECURITY_STORE_SAMPLE', desc: 'Keep a redacted sample of blocked prompts (Security page).' },
        { label: 'Advanced injection check', value: f.security.injectionLlm ? `on · ${f.security.injectionBackend === 'http' ? 'classifier' : 'llm-judge'}` : 'off', on: f.security.injectionLlm, env: 'SECURITY_INJECTION_LLM', desc: `2nd-pass ${f.security.injectionBackend === 'http' ? 'model classifier (Prompt Guard/Lakera, low latency)' : 'LLM-as-judge'} for obfuscated injections. Toggle live in Runtime policy.` },
        { label: 'Multilingual PII (NER)', value: f.security.piiNer ? 'on' : (f.security.piiNerWired ? 'off · ready' : 'off · no sidecar'), on: f.security.piiNer, env: 'SECURITY_PII_NER', desc: 'NER model for addresses/orgs/locations across languages (needs pii-guard sidecar). Toggle live in Runtime policy.' },
        { label: 'Exhaustive secret scan', value: f.security.secretsScanner ? 'on' : (f.security.secretsScannerWired ? 'off · ready' : 'off · no sidecar'), on: f.security.secretsScanner, env: 'SECURITY_SECRETS', desc: 'Gitleaks sidecar (150+ rules) for the long tail of secret formats. Toggle live in Runtime policy.' },
        { label: 'Cross-layer fusion', value: f.security.fusion ? 'on' : 'off', on: f.security.fusion, env: 'SECURITY_FUSION', desc: 'Calibrated multi-signal risk scoring across all detectors (fewer false pos/neg). Toggle live in Runtime policy.' },
      ],
    },
    {
      title: 'Routing & resilience',
      rows: [
        { label: 'Default strategy', value: f.routing.strategy, env: 'DEFAULT_ROUTING_STRATEGY', desc: 'explicit · cheapest · fastest · fallback · balanced.' },
        { label: 'Max retries', value: String(f.routing.retryMax), env: 'RETRY_MAX', desc: 'Per-candidate retries on retryable errors.' },
      ],
    },
    {
      title: 'Rate limits',
      rows: [
        { label: 'Data plane', value: `${f.rateLimit.rpm} rpm`, env: 'RATE_LIMIT_RPM', desc: 'Per-key limit on /v1/* (chat, embeddings…).' },
        { label: 'Control plane', value: `${f.rateLimit.apiRpm} rpm`, env: 'API_RATE_LIMIT_RPM', desc: 'Per-key limit on /api/* (dashboard).' },
      ],
    },
    {
      title: 'Auth & logging',
      rows: [
        { label: 'Auth strategy', value: f.auth.strategy, env: 'AUTH_STRATEGY', desc: 'apikey · jwt · both (SSO/OIDC seam).' },
        { label: 'Log prompts', value: f.logging.prompts ? 'on' : 'off', on: f.logging.prompts, env: 'LOG_PROMPTS', desc: 'Store prompt + response on the Logs page.' },
        { label: 'Prompt cap', value: `${f.logging.maxChars} chars`, env: 'LOG_PROMPTS_MAX_CHARS', desc: 'Truncation cap per stored message/response.' },
      ],
    },
  ];

  return (
    <Card title="Gateway configuration">
      <p className="mb-4 text-sm text-ink-2">
        Read-only snapshot of what the gateway is running now (<code className="rounded bg-surface-hover px-1 py-0.5 text-xs text-ink">GET /api/meta</code>).
        These are set via environment variables — edit <code className="rounded bg-surface-hover px-1 py-0.5 text-xs text-ink">.env</code> and restart the gateway to change them.
      </p>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {groups.map((g) => (
          <div key={g.title}>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-3">{g.title}</div>
            <div className="space-y-1.5">
              {g.rows.map((r) => (
                <div key={r.env} className="flex items-start justify-between gap-3 rounded-lg border border-line bg-surface-raised px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-sm text-ink">{r.label}</div>
                    <div className="text-xs text-ink-3">{r.desc}</div>
                    <code className="mt-0.5 inline-block font-mono text-[10.5px] text-ink-3/80">{r.env}</code>
                  </div>
                  <div className="shrink-0">
                    {r.on === undefined ? (
                      <span className="tnum rounded bg-surface-hover px-2 py-0.5 text-xs text-ink">{r.value}</span>
                    ) : (
                      <Badge tone={r.on ? 'good' : 'neutral'} dot={false}>{r.value}</Badge>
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

function Providers({ meta }: { meta: MetaInfo }) {
  const configured = meta.providers.filter((p) => p.configured);
  const missing = meta.providers.filter((p) => !p.configured);
  const envOf = (name: string) => `${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
  return (
    <Card title={`Providers · ${configured.length}/${meta.providers.length} configured`}>
      <div className="flex flex-wrap gap-2">
        {configured.map((p) => (
          <span key={p.name} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm" style={{ borderColor: 'rgba(12,163,12,0.35)', background: 'rgba(12,163,12,0.08)', color: '#4ade80' }}>
            <span className="h-1.5 w-1.5 rounded-full bg-good" />
            {p.name}{p.local && <span className="text-[10px] uppercase text-ink-3">local</span>}
          </span>
        ))}
      </div>
      {missing.length > 0 && (
        <>
          <div className="mb-2 mt-4 text-xs text-ink-3">Set a key in <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">.env</code> to enable:</div>
          <div className="flex flex-wrap gap-2">
            {missing.map((p) => (
              <span key={p.name} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-raised px-3 py-1.5 text-sm text-ink-3">
                {p.name}<span className="font-mono text-[10px] text-ink-3/70">{envOf(p.name)}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
