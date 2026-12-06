import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../lib/api';
import { num, usdFromMicros } from '../lib/format';
import {
  GRID,
  axisProps,
  cursorFill,
  tooltipItemStyle,
  tooltipLabelStyle,
  tooltipStyle,
} from '../lib/chart-theme';
import { Card, PageHeader, QueryState, StateBlock } from '../components/ui';

const GROUPS = [
  { key: 'provider', label: 'Provider' },
  { key: 'model', label: 'Model' },
  { key: 'projectId', label: 'Project' },
  { key: 'userId', label: 'User' },
] as const;

export function Cost() {
  const [groupBy, setGroupBy] = useState<string>('provider');
  const cost = useQuery({ queryKey: ['cost', groupBy], queryFn: () => api.cost({}, groupBy) });
  const forecast = useQuery({ queryKey: ['forecast'], queryFn: () => api.forecast() });

  const rows = cost.data ?? [];
  const chartData = rows.map((r) => ({ key: r.key, cost: r.costMicros / 1_000_000 }));
  const maxCost = Math.max(1, ...rows.map((r) => r.costMicros));

  return (
    <>
      <PageHeader
        title="Cost"
        subtitle="Spend broken down by dimension, last 30 days"
        actions={
          <div className="flex rounded-lg border border-line bg-surface-raised p-0.5">
            {GROUPS.map((g) => (
              <button
                key={g.key}
                onClick={() => setGroupBy(g.key)}
                aria-pressed={groupBy === g.key}
                style={{ background: groupBy === g.key ? 'rgba(57,135,229,0.15)' : undefined }}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  groupBy === g.key ? 'text-accent' : 'text-ink-3 hover:text-ink-2'
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title={`Cost by ${groupBy.replace('Id', '')}`} className="lg:col-span-2">
          <QueryState query={cost} isEmpty={rows.length === 0} empty="No spend in range." />
          {rows.length > 0 && (
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={chartData} margin={{ left: -12, right: 8, top: 10 }}>
                <defs>
                  <linearGradient id="costbar" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3987e5" />
                    <stop offset="100%" stopColor="#256abf" />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="key" {...axisProps} />
                <YAxis {...axisProps} width={48} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelStyle={tooltipLabelStyle}
                  itemStyle={tooltipItemStyle}
                  cursor={cursorFill}
                  formatter={(v: number) => [`$${v.toFixed(4)}`, 'cost']}
                />
                <Bar dataKey="cost" fill="url(#costbar)" radius={[4, 4, 0, 0]} maxBarSize={54} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Card>

        <Card title="Breakdown">
          <div className="space-y-3.5">
            {rows.map((r) => (
              <div key={r.key}>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-ink">{r.key}</span>
                  <span className="tnum text-ink-2">
                    {usdFromMicros(r.costMicros)}{' '}
                    <span className="text-ink-3">· {num(r.requests)}</span>
                  </span>
                </div>
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-hover">
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: `${(r.costMicros / maxCost) * 100}%` }}
                  />
                </div>
              </div>
            ))}
            {rows.length === 0 && <StateBlock label="—" />}
          </div>
          {forecast.data && (
            <div className="mt-5 border-t border-line pt-4">
              <div className="text-[11px] uppercase tracking-wider text-ink-3">Projected month</div>
              <div className="mt-1 tnum text-xl font-semibold" style={{ color: '#9085e9' }}>
                {usdFromMicros(forecast.data.projectedMicros)}
              </div>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
