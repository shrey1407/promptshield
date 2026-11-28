import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { shortDate } from '../lib/format';
import { Card, PageHeader, StateBlock } from '../components/ui';

const SEV: Record<string, { border: string; glow: string; dot: string }> = {
  critical: { border: 'rgba(208,59,59,0.35)', glow: 'rgba(208,59,59,0.10)', dot: '#f26d6d' },
  warning: { border: 'rgba(250,178,25,0.35)', glow: 'rgba(250,178,25,0.08)', dot: '#fab219' },
  info: { border: 'rgba(57,135,229,0.35)', glow: 'rgba(57,135,229,0.08)', dot: '#5aa2f0' },
};

export function Alerts() {
  const qc = useQueryClient();
  const alerts = useQuery({ queryKey: ['alerts'], queryFn: () => api.alerts() });
  const mutate = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'acknowledged' | 'resolved' }) => api.updateAlert(id, status),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts'] }),
    onError: (e) => alert(`Couldn't update alert: ${(e as Error).message}`),
  });
  const rows = alerts.data ?? [];

  return (
    <>
      <PageHeader title="Alerts" subtitle="Budget, security, and reliability alerts" />
      {alerts.isError && (
        <Card>
          <StateBlock tone="error" label={(alerts.error as Error).message} />
        </Card>
      )}
      {!alerts.isError && rows.length === 0 && (
        <Card>
          <StateBlock label={alerts.isLoading ? 'Loading…' : 'No alerts firing.'} />
        </Card>
      )}
      <div className="space-y-3">
        {rows.map((a) => {
          const s = SEV[a.severity] ?? SEV.info!;
          return (
            <div
              key={a.id}
              className={`flex items-start justify-between rounded-xl border p-4 transition ${a.status === 'resolved' ? 'opacity-45' : ''}`}
              style={{ borderColor: s.border, background: `linear-gradient(180deg, ${s.glow}, transparent)` }}
            >
              <div className="flex items-start gap-3">
                <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.dot, boxShadow: `0 0 10px ${s.dot}` }} />
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-ink">{a.message}</span>
                    {a.count > 1 && <span className="rounded bg-surface-hover px-1.5 py-0.5 text-xs tnum text-ink-3">×{a.count}</span>}
                  </div>
                  <div className="mt-1 text-xs text-ink-3">
                    {a.type} · {a.status} · last seen {shortDate(a.lastSeenAt)}
                  </div>
                </div>
              </div>
              {a.status === 'firing' && (
                <div className="flex shrink-0 gap-2">
                  <button onClick={() => mutate.mutate({ id: a.id, status: 'acknowledged' })} className="btn-ghost px-3 py-1 text-xs">Ack</button>
                  <button onClick={() => mutate.mutate({ id: a.id, status: 'resolved' })} className="btn-ghost px-3 py-1 text-xs">Resolve</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
