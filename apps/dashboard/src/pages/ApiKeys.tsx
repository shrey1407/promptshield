import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { CreatedApiKey } from '../lib/types';
import { Badge, Card, PageHeader, StateBlock } from '../components/ui';

const ROLES = ['viewer', 'member', 'admin', 'owner'] as const;
const SCOPES = ['chat', 'embeddings', 'completions'] as const;

export function ApiKeys() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api.listKeys() });

  const [name, setName] = useState('');
  const [role, setRole] = useState<(typeof ROLES)[number]>('member');
  const [scopes, setScopes] = useState<string[]>(['chat', 'embeddings']);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: () => api.createKey({ name, role, scopes }),
    onSuccess: (res) => {
      setCreated(res);
      setName('');
      void qc.invalidateQueries({ queryKey: ['keys'] });
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeKey(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['keys'] }),
  });

  const toggleScope = (s: string) =>
    setScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));

  const copy = async () => {
    if (!created) return;
    await navigator.clipboard.writeText(created.secret).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const rows = keys.data ?? [];

  return (
    <>
      <PageHeader
        title="API Keys"
        subtitle="Issue keys for your apps to call the gateway. Each app sends its key as the Bearer token."
      />

      {/* One-time secret reveal */}
      {created && (
        <div className="mb-4 rounded-xl border p-4" style={{ borderColor: 'rgba(12,163,12,0.4)', background: 'rgba(12,163,12,0.06)' }}>
          <div className="text-sm font-semibold text-ink">Key “{created.apiKey.name}” created — copy it now</div>
          <div className="mt-1 text-xs text-ink-2">This secret is shown once and never stored in the clear. If you lose it, revoke and create a new one.</div>
          <div className="mt-2 flex gap-2">
            <input readOnly value={created.secret} className="field flex-1 font-mono text-[13px]" />
            <button onClick={copy} className="btn-primary">{copied ? 'Copied' : 'Copy'}</button>
            <button onClick={() => setCreated(null)} className="btn">Dismiss</button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Create */}
        <Card title="Create a key" className="lg:col-span-1">
          <div className="space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs text-ink-3">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. web-app-prod" className="field w-full" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-ink-3">Role</span>
              <select value={role} onChange={(e) => setRole(e.target.value as (typeof ROLES)[number])} className="field w-full">
                {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <div>
              <span className="mb-1 block text-xs text-ink-3">Scopes</span>
              <div className="flex flex-wrap gap-3">
                {SCOPES.map((s) => (
                  <label key={s} className="flex cursor-pointer items-center gap-1.5 text-sm text-ink-2">
                    <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggleScope(s)} /> {s}
                  </label>
                ))}
              </div>
            </div>
            <button
              onClick={() => create.mutate()}
              disabled={!name.trim() || scopes.length === 0 || create.isPending}
              className="btn-primary w-full disabled:opacity-50"
            >
              {create.isPending ? 'Creating…' : 'Create key'}
            </button>
            {create.isError && <div className="text-xs text-serious">{(create.error as Error).message}</div>}
            <p className="text-[11px] text-ink-3">A key can’t be granted a higher role than yours. The gateway holds provider keys — this key only authorizes calls to PromptShield.</p>
          </div>
        </Card>

        {/* List */}
        <Card title={`Keys · ${rows.length}`} className="lg:col-span-2">
          {keys.isError && <StateBlock tone="error" label={(keys.error as Error).message} />}
          {!keys.isError && rows.length === 0 && <StateBlock label={keys.isLoading ? 'Loading…' : 'No keys yet — create one.'} />}
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                    <th className="pb-2 font-medium">Name</th>
                    <th className="pb-2 font-medium">Prefix</th>
                    <th className="pb-2 font-medium">Role</th>
                    <th className="pb-2 font-medium">Scopes</th>
                    <th className="pb-2 font-medium">Status</th>
                    <th className="pb-2 text-right font-medium"></th>
                  </tr>
                </thead>
                <tbody className="text-ink-2">
                  {rows.map((k) => (
                    <tr key={k.id} className="border-t border-line">
                      <td className="py-2.5 text-ink">{k.name}</td>
                      <td className="py-2.5 font-mono text-xs">{k.prefix}…</td>
                      <td className="py-2.5">{k.role}</td>
                      <td className="py-2.5 text-xs">{k.scopes.join(', ')}</td>
                      <td className="py-2.5">
                        <Badge tone={k.status === 'active' ? 'good' : 'neutral'} dot={false}>{k.status}</Badge>
                      </td>
                      <td className="py-2.5 text-right">
                        {k.status === 'active' && (
                          <button
                            onClick={() => { if (confirm(`Revoke “${k.name}”? Apps using it will stop working within ~30s.`)) revoke.mutate(k.id); }}
                            disabled={revoke.isPending}
                            className="text-xs text-serious hover:underline disabled:opacity-50"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
