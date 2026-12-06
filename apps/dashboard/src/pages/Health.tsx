import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { BillingRow, ProviderHealthView } from '../lib/types';
import { currency, ms } from '../lib/format';
import { Badge, Card, PageHeader, QueryState, StatusBadge } from '../components/ui';

/** No credential set: expected on a fresh install, so shown muted rather than as a failure. */
const healthUnconfigured = (h: ProviderHealthView) => h.status === 'unconfigured';
const billingUnconfigured = (b: BillingRow) =>
  !b.available && /missing credential/i.test(b.detail ?? '');

/** Configured providers first; stable sort keeps registry order within each group. */
function configuredFirst<T>(rows: T[], unconfigured: (row: T) => boolean): T[] {
  return [...rows].sort((a, b) => Number(unconfigured(a)) - Number(unconfigured(b)));
}

export function Health() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api.health(),
    refetchInterval: 15_000,
  });
  const billing = useQuery({ queryKey: ['billing'], queryFn: () => api.billing() });
  const rows = configuredFirst(health.data ?? [], healthUnconfigured);
  const balances = configuredFirst(billing.data ?? [], billingUnconfigured);

  return (
    <>
      <PageHeader
        title="Provider Health"
        subtitle="Live availability, latency, and credits across providers"
      />

      <Card title="Providers" className="mb-4">
        <QueryState query={health} isEmpty={rows.length === 0} empty="No health data yet." />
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
                {rows.map((r) => {
                  const probed = r.status !== 'unknown' && r.status !== 'unconfigured';
                  return (
                    <tr
                      key={r.provider}
                      className={`border-t border-line transition hover:bg-surface-hover ${healthUnconfigured(r) ? 'text-ink-3' : ''}`}
                    >
                      <td
                        className={`py-2.5 font-medium ${healthUnconfigured(r) ? '' : 'text-ink'}`}
                      >
                        {r.provider}
                      </td>
                      <td className="py-2.5">
                        <StatusBadge status={r.status} kind="health" />
                      </td>
                      <td className="py-2.5 text-right tnum">{probed ? ms(r.latencyMs) : '—'}</td>
                      <td className="py-2.5 text-right tnum">
                        {probed && r.checkedAt ? `${Math.round(r.successRate * 100)}%` : '—'}
                      </td>
                      <td className="py-2.5 text-xs text-ink-3">{r.detail ?? ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Billing & credits">
        <QueryState query={billing} isEmpty={balances.length === 0} empty="No billing sources." />
        {balances.length > 0 && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {balances.map((b) => (
              <BalanceCard key={b.provider} row={b} />
            ))}
          </div>
        )}
      </Card>
    </>
  );
}

function BalanceCard({ row: b }: { row: BillingRow }) {
  const unconfigured = billingUnconfigured(b);
  return (
    <div
      className={`rounded-lg border border-line bg-surface-raised p-3.5 ${unconfigured ? 'opacity-60' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={`text-sm font-medium ${unconfigured ? 'text-ink-2' : 'text-ink'}`}>
          {b.provider}
        </span>
        {b.category && b.category !== 'llm' && (
          <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-3">
            {b.category}
          </span>
        )}
      </div>
      {unconfigured ? (
        <div className="mt-1.5">
          <Badge tone="neutral">not configured</Badge>
        </div>
      ) : b.available && b.display ? (
        <div className="mt-1 text-sm font-semibold" style={{ color: '#4ade80' }}>
          {b.display}
        </div>
      ) : b.available && b.balance ? (
        <div className="mt-1 tnum text-lg font-semibold" style={{ color: '#4ade80' }}>
          {currency(b.balance.amount, b.balance.currency)}
        </div>
      ) : (
        <div className="mt-1 text-xs text-ink-3">{b.detail ?? 'not available'}</div>
      )}
    </div>
  );
}
