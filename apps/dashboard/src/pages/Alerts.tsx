import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../components/auth-context';
import { roleAtLeast } from '../lib/roles';
import { api, errorMessage } from '../lib/api';
import type { AlertItem } from '../lib/types';
import { shortDate } from '../lib/format';
import { Badge, Card, PageHeader, QueryState, type Tone } from '../components/ui';

const SEV: Record<
  AlertItem['severity'],
  { tone: Tone; border: string; glow: string; dot: string }
> = {
  critical: {
    tone: 'critical',
    border: 'rgba(208,59,59,0.35)',
    glow: 'rgba(208,59,59,0.10)',
    dot: '#f26d6d',
  },
  warning: {
    tone: 'warning',
    border: 'rgba(250,178,25,0.35)',
    glow: 'rgba(250,178,25,0.08)',
    dot: '#fab219',
  },
  info: {
    tone: 'info',
    border: 'rgba(57,135,229,0.35)',
    glow: 'rgba(57,135,229,0.08)',
    dot: '#5aa2f0',
  },
};

/** Gateway-wide alerts (provider health, low credits) are stored under this org and shown to everyone. */
const GLOBAL_ORG = 'system';

type AlertUpdate = { id: string; status: 'acknowledged' | 'resolved' };

export function Alerts() {
  const qc = useQueryClient();
  // Gateway-wide alerts are shared by every tenant; the gateway lets only admins change them.
  const canManageGlobal = roleAtLeast(useAuth().user.role, 'admin');
  const alerts = useQuery({ queryKey: ['alerts'], queryFn: () => api.alerts() });
  const update = useMutation({
    mutationFn: ({ id, status }: AlertUpdate) => api.updateAlert(id, status),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts'] }),
  });
  const rows = alerts.data ?? [];

  return (
    <>
      <PageHeader title="Alerts" subtitle="Budget, security, and reliability alerts" />
      {(alerts.isError || rows.length === 0) && (
        <Card className="mb-3">
          <QueryState query={alerts} isEmpty={rows.length === 0} empty="No alerts firing." />
        </Card>
      )}
      <div className="space-y-3">
        {rows.map((a) => (
          <AlertRow
            key={a.id}
            alert={a}
            canUpdate={a.organizationId !== GLOBAL_ORG || canManageGlobal}
            busy={update.isPending && update.variables?.id === a.id}
            error={
              update.isError && update.variables?.id === a.id ? errorMessage(update.error) : null
            }
            onUpdate={(status) => update.mutate({ id: a.id, status })}
          />
        ))}
      </div>
    </>
  );
}

function AlertRow({
  alert: a,
  canUpdate,
  busy,
  error,
  onUpdate,
}: {
  alert: AlertItem;
  canUpdate: boolean;
  busy: boolean;
  error: string | null;
  onUpdate: (status: AlertUpdate['status']) => void;
}) {
  const s = SEV[a.severity] ?? SEV.info;
  return (
    <div
      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4 transition ${a.status === 'resolved' ? 'opacity-45' : ''}`}
      style={{
        borderColor: s.border,
        background: `linear-gradient(180deg, ${s.glow}, transparent)`,
      }}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ background: s.dot, boxShadow: `0 0 10px ${s.dot}` }}
          aria-hidden
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {/* Severity in words, not just the dot's color. */}
            <Badge tone={s.tone} dot={false}>
              {a.severity}
            </Badge>
            {a.organizationId === GLOBAL_ORG && (
              <Badge
                tone="neutral"
                dot={false}
                title="Gateway-wide alert, shared by every organization"
              >
                global
              </Badge>
            )}
            <span className="font-medium text-ink">{a.message}</span>
            {a.count > 1 && (
              <span className="rounded bg-surface-hover px-1.5 py-0.5 text-xs tnum text-ink-3">
                ×{a.count}
              </span>
            )}
          </div>
          <div className="mt-1 text-xs text-ink-3">
            {a.type} · {a.status} · last seen {shortDate(a.lastSeenAt)}
          </div>
          {error && (
            <div role="alert" className="mt-1.5 text-xs text-serious">
              Couldn't update: {error}
            </div>
          )}
        </div>
      </div>
      {a.status !== 'resolved' && canUpdate && (
        <div className="flex shrink-0 gap-2">
          {a.status === 'firing' && (
            <button
              onClick={() => onUpdate('acknowledged')}
              disabled={busy}
              className="btn-ghost px-3 py-1 text-xs disabled:opacity-50"
            >
              Ack
            </button>
          )}
          <button
            onClick={() => onUpdate('resolved')}
            disabled={busy}
            className="btn-ghost px-3 py-1 text-xs disabled:opacity-50"
          >
            Resolve
          </button>
        </div>
      )}
    </div>
  );
}
