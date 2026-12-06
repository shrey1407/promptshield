import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { ApiKeyItem, CreatedApiKey } from '../lib/types';
import { grantableRoles, outranks, type Role } from '../lib/roles';
import { Badge, Card, PageHeader, QueryState } from '../components/ui';
import { useAuth } from '../components/auth-context';

const SCOPES = ['chat', 'embeddings', 'completions'] as const;

export function ApiKeys() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api.listKeys() });

  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [scopes, setScopes] = useState<string[]>(['chat', 'embeddings']);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);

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

  const rows = keys.data ?? [];

  return (
    <>
      <PageHeader
        title="API Keys"
        subtitle="Issue keys for your apps to call the gateway. Each app sends its key as the Bearer token."
      />

      {created && <SecretReveal created={created} onDismiss={() => setCreated(null)} />}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Create */}
        <Card title="Create a key" className="lg:col-span-1">
          <div className="space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs text-ink-3">Name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. web-app-prod"
                className="field w-full"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-ink-3">Role</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
                className="field w-full"
              >
                {grantableRoles(user.role).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <fieldset>
              <legend className="mb-1 block text-xs text-ink-3">Scopes</legend>
              <div className="flex flex-wrap gap-3">
                {SCOPES.map((s) => (
                  <label
                    key={s}
                    className="flex cursor-pointer items-center gap-1.5 text-sm text-ink-2"
                  >
                    <input
                      type="checkbox"
                      checked={scopes.includes(s)}
                      onChange={() => toggleScope(s)}
                    />{' '}
                    {s}
                  </label>
                ))}
              </div>
            </fieldset>
            <button
              onClick={() => create.mutate()}
              disabled={!name.trim() || scopes.length === 0 || create.isPending}
              className="btn-primary w-full disabled:opacity-50"
            >
              {create.isPending ? 'Creating…' : 'Create key'}
            </button>
            {create.isError && (
              <div role="alert" className="text-xs text-serious">
                {errorMessage(create.error)}
              </div>
            )}
            <p className="text-[11px] text-ink-3">
              A key can’t be granted a higher role than yours. The gateway holds provider keys —
              this key only authorizes calls to PromptShield.
            </p>
          </div>
        </Card>

        {/* List */}
        <Card title={`Keys · ${rows.length}`} className="lg:col-span-2">
          <QueryState query={keys} isEmpty={rows.length === 0} empty="No keys yet — create one." />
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
                    <th className="pb-2 text-right font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="text-ink-2">
                  {rows.map((k) => (
                    <KeyRow
                      key={k.id}
                      apiKey={k}
                      // The gateway refuses to revoke a key whose role outranks yours, so don't offer it.
                      canRevoke={k.status === 'active' && !outranks(k.role, user.role)}
                      busy={revoke.isPending && revoke.variables === k.id}
                      error={
                        revoke.isError && revoke.variables === k.id
                          ? errorMessage(revoke.error)
                          : null
                      }
                      onRevoke={() => {
                        if (
                          confirm(
                            `Revoke “${k.name}”? Apps using it will stop working within ~30s.`,
                          )
                        )
                          revoke.mutate(k.id);
                      }}
                    />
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

function KeyRow({
  apiKey: k,
  canRevoke,
  busy,
  error,
  onRevoke,
}: {
  apiKey: ApiKeyItem;
  canRevoke: boolean;
  busy: boolean;
  error: string | null;
  onRevoke: () => void;
}) {
  return (
    <tr className="border-t border-line align-top">
      <td className="py-2.5 text-ink">{k.name}</td>
      <td className="py-2.5 font-mono text-xs">{k.prefix}…</td>
      <td className="py-2.5">{k.role}</td>
      <td className="py-2.5 text-xs">{k.scopes.join(', ')}</td>
      <td className="py-2.5">
        <Badge tone={k.status === 'active' ? 'good' : 'neutral'} dot={false}>
          {k.status}
        </Badge>
      </td>
      <td className="py-2.5 text-right">
        {canRevoke && (
          <button
            onClick={onRevoke}
            disabled={busy}
            className="text-xs text-serious hover:underline disabled:opacity-50"
          >
            {busy ? 'Revoking…' : 'Revoke'}
          </button>
        )}
        {error && (
          <div role="alert" className="mt-1 max-w-[16rem] text-[11px] text-serious">
            Couldn't revoke: {error}
          </div>
        )}
      </td>
    </tr>
  );
}

/** One-time reveal of a new key's secret. */
function SecretReveal({ created, onDismiss }: { created: CreatedApiKey; onDismiss: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copySecret = async () => {
    try {
      // navigator.clipboard is undefined outside secure contexts (plain http on a non-localhost host).
      if (!navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(created.secret);
      setCopy('copied');
      setTimeout(() => setCopy('idle'), 1500);
    } catch {
      setCopy('failed');
      inputRef.current?.select(); // ready for a manual Cmd/Ctrl+C
    }
  };

  return (
    <div
      className="mb-4 rounded-xl border p-4"
      style={{ borderColor: 'rgba(12,163,12,0.4)', background: 'rgba(12,163,12,0.06)' }}
    >
      <div className="text-sm font-semibold text-ink">
        Key “{created.apiKey.name}” created — copy it now
      </div>
      <div className="mt-1 text-xs text-ink-2">
        This secret is shown once and never stored in the clear. If you lose it, revoke and create a
        new one.
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          ref={inputRef}
          readOnly
          value={created.secret}
          aria-label="New API key secret"
          onFocus={(e) => e.target.select()}
          className="field min-w-0 flex-1 font-mono text-[13px]"
        />
        <button onClick={copySecret} className="btn-primary">
          {copy === 'copied' ? 'Copied' : 'Copy'}
        </button>
        <button onClick={onDismiss} className="btn">
          Dismiss
        </button>
      </div>
      {copy === 'failed' && (
        <div role="alert" className="mt-2 text-xs text-serious">
          Couldn't copy to the clipboard — the key is selected, press Cmd/Ctrl+C to copy it.
        </div>
      )}
    </div>
  );
}
