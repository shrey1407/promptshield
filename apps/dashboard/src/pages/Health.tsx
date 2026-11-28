import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { ms } from '../lib/format';
import { Card, PageHeader, StateBlock, StatusBadge } from '../components/ui';

export function Health() {
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.health(), refetchInterval: 15_000 });
  const billing = useQuery({ queryKey: ['billing'], queryFn: () => api.billing() });
  const rows = health.data ?? [];

  return (
    <>
      <PageHeader title="Provider Health" subtitle="Live availability, latency, and credits across providers" />

      <Card title="Providers" className="mb-4">
        {health.isError && <StateBlock tone="error" label={(health.error as Error).message} />}
        {rows.length === 0 && !health.isError && (
          <StateBlock label={health.isLoading ? 'Loading…' : 'No health data yet.'} />
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                  <th className="pb-2 font-medium">Provider</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 text-right font-medium">Latency</th>
                  <th className="pb-2 text-right font-medium">Success</th>
                  <th className="pb-2 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="text-ink-2">
                {rows.map((r) => (
                  <tr key={r.provider} className="border-t border-line transition hover:bg-surface-hover">
                    <td className="py-2.5 font-medium text-ink">{r.provider}</td>
                    <td className="py-2.5"><StatusBadge status={r.status} kind="health" /></td>
                    <td className="py-2.5 text-right tnum">{r.status === 'unknown' ? '—' : ms(r.latencyMs)}</td>
                    <td className="py-2.5 text-right tnum">{r.checkedAt ? `${Math.round(r.successRate * 100)}%` : '—'}</td>
                    <td className="py-2.5 text-xs text-ink-3">{r.detail ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Billing & credits">
        {billing.data ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {billing.data.map((b) => (
              <div key={b.provider} className="rounded-lg border border-line bg-surface-raised p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-ink">{b.provider}</span>
                  {b.category && b.category !== 'llm' && (
                    <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-3">
                      {b.category}
                    </span>
                  )}
                </div>
                {b.available && b.display ? (
                  <div className="mt-1 text-sm font-semibold" style={{ color: '#4ade80' }}>{b.display}</div>
                ) : b.available && b.balance ? (
                  <div className="mt-1 tnum text-lg font-semibold" style={{ color: '#4ade80' }}>
                    ${b.balance.amount.toLocaleString()} {b.balance.currency}
                  </div>
                ) : (
                  <div className="mt-1 text-xs text-ink-3">{b.detail ?? 'not available'}</div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <StateBlock label={billing.isLoading ? 'Loading…' : '—'} />
        )}
      </Card>
    </>
  );
}
