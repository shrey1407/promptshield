import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import { usdFromMicros } from '../lib/format';
import { Badge, Card, PageHeader, QueryState } from '../components/ui';

export function Budgets() {
  const qc = useQueryClient();
  const budgets = useQuery({ queryKey: ['budgets'], queryFn: () => api.budgets() });

  const [period, setPeriod] = useState<'daily' | 'monthly'>('monthly');
  const [limitUsd, setLimitUsd] = useState('100');
  const [onExceed, setOnExceed] = useState<'warn' | 'block'>('block');
  const [error, setError] = useState('');

  const create = useMutation({
    mutationFn: () => api.createBudget({ window: period, limitUsd: Number(limitUsd), onExceed }),
    onSuccess: () => {
      setError('');
      qc.invalidateQueries({ queryKey: ['budgets'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const rows = budgets.data ?? [];

  return (
    <>
      <PageHeader title="Budgets" subtitle="Spend caps enforced per organization / project" />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title="Active budgets" className="lg:col-span-2">
          <QueryState
            query={budgets}
            isEmpty={rows.length === 0}
            empty="No budgets — create one to cap spend."
          />
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                    <th className="pb-2 font-medium">Scope</th>
                    <th className="pb-2 font-medium">Window</th>
                    <th className="pb-2 text-right font-medium">Limit</th>
                    <th className="pb-2 font-medium">On exceed</th>
                  </tr>
                </thead>
                <tbody className="text-ink-2">
                  {rows.map((b) => (
                    <tr
                      key={b.id}
                      className="border-t border-line transition hover:bg-surface-hover"
                    >
                      <td className="py-2.5 text-ink">{b.projectId ?? 'organization'}</td>
                      <td className="py-2.5">{b.window}</td>
                      <td className="py-2.5 text-right tnum text-ink">
                        {usdFromMicros(b.limitMicros)}
                      </td>
                      <td className="py-2.5">
                        <Badge tone={b.onExceed === 'block' ? 'critical' : 'warning'}>
                          {b.onExceed}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="New budget">
          <div className="space-y-3">
            <label className="block text-xs text-ink-3">
              Window
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value as 'daily' | 'monthly')}
                className="field mt-1 w-full"
              >
                <option value="daily">daily</option>
                <option value="monthly">monthly</option>
              </select>
            </label>
            <label className="block text-xs text-ink-3">
              Limit (USD)
              <input
                value={limitUsd}
                onChange={(e) => setLimitUsd(e.target.value)}
                type="number"
                className="field mt-1 w-full tnum"
              />
            </label>
            <label className="block text-xs text-ink-3">
              On exceed
              <select
                value={onExceed}
                onChange={(e) => setOnExceed(e.target.value as 'warn' | 'block')}
                className="field mt-1 w-full"
              >
                <option value="block">block</option>
                <option value="warn">warn</option>
              </select>
            </label>
            <button
              onClick={() => create.mutate()}
              disabled={create.isPending}
              className="btn-primary w-full disabled:opacity-50"
            >
              {create.isPending ? 'Creating…' : 'Create budget'}
            </button>
            {error && <p className="text-xs text-critical">{error}</p>}
          </div>
        </Card>
      </div>
    </>
  );
}
