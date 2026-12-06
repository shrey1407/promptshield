import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import type { UserItem } from '../../lib/types';
import { grantableRoles, outranks, type Role } from '../../lib/roles';
import { Card, QueryState } from '../../components/ui';
import { useAuth } from '../../components/auth-context';

export function TeamCard() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api.listUsers() });

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('member');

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
        People who can log into this dashboard. Admins add teammates here (no open sign-up on an
        infra gateway). A user’s role can’t exceed yours.
      </p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              placeholder="teammate@company.com"
              aria-label="New user's email"
              className="field"
            />
            <input
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              autoComplete="new-password"
              placeholder="temp password (≥6)"
              aria-label="Temporary password (at least 6 characters)"
              className="field"
            />
          </div>
          <div className="flex items-center gap-2">
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              aria-label="New user's role"
              className="field"
            >
              {grantableRoles(user.role).map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <button
              onClick={() => create.mutate()}
              disabled={!email.includes('@') || password.length < 6 || create.isPending}
              className="btn-primary disabled:opacity-50"
            >
              {create.isPending ? 'Adding…' : 'Add user'}
            </button>
          </div>
          {create.isError && (
            <div role="alert" className="text-xs text-serious">
              {errorMessage(create.error)}
            </div>
          )}
        </div>

        <div>
          <QueryState query={users} isEmpty={rows.length === 0} empty="No users." />
          {rows.length > 0 && (
            <div className="space-y-1.5">
              {rows.map((u) => (
                <UserRow
                  key={u.id}
                  member={u}
                  isSelf={u.id === user.id}
                  // You can't remove yourself, and the gateway refuses to remove someone who outranks you.
                  canRemove={u.id !== user.id && !outranks(u.role, user.role)}
                  busy={remove.isPending && remove.variables === u.id}
                  error={
                    remove.isError && remove.variables === u.id ? errorMessage(remove.error) : null
                  }
                  onRemove={() => {
                    if (confirm(`Remove ${u.email}? They can no longer sign in.`))
                      remove.mutate(u.id);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function UserRow({
  member: u,
  isSelf,
  canRemove,
  busy,
  error,
  onRemove,
}: {
  member: UserItem;
  isSelf: boolean;
  canRemove: boolean;
  busy: boolean;
  error: string | null;
  onRemove: () => void;
}) {
  return (
    <div className="rounded-lg border border-line bg-surface-raised px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm text-ink">
            {u.email}
            {isSelf && <span className="ml-1 text-[10px] text-ink-3">(you)</span>}
          </div>
          <div className="text-[10px] uppercase tracking-wide text-ink-3">{u.role}</div>
        </div>
        {canRemove && (
          <button
            onClick={onRemove}
            disabled={busy}
            className="text-xs text-serious hover:underline disabled:opacity-50"
          >
            {busy ? 'Removing…' : 'Remove'}
          </button>
        )}
      </div>
      {error && (
        <div role="alert" className="mt-1 text-[11px] text-serious">
          Couldn't remove: {error}
        </div>
      )}
    </div>
  );
}
