import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, errorMessage } from '../lib/api';
import { dayLabel, ms, num, pct, usdFromMicros } from '../lib/format';
import { useDailyUsage } from '../lib/usage';
import {
  BORDER_STRONG,
  GRID,
  axisProps,
  tooltipItemStyle,
  tooltipLabelStyle,
  tooltipStyle,
} from '../lib/chart-theme';
import { Card, Kpi, PageHeader, QueryState, StateBlock } from '../components/ui';

export function Overview() {
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => api.overview({}) });
  const usage = useDailyUsage();
  const forecast = useQuery({ queryKey: ['forecast'], queryFn: () => api.forecast() });

  if (overview.isError) {
    return (
      <>
        <PageHeader title="Overview" />
        <Card>
          <StateBlock
            tone="error"
            label={`Couldn't load analytics: ${errorMessage(overview.error)}. Check that the gateway is running and reachable.`}
          />
        </Card>
      </>
    );
  }

  const o = overview.data;
  // Zero-filled daily series: sparse days stay on a true time axis instead of sitting side by side.
  const series = usage.data?.series ?? [];
  const hasTraffic = (usage.data?.points.length ?? 0) > 0;
  const spend = series.map((p) => ({ period: p.period, cost: p.costMicros / 1_000_000 }));

  const forecastPct = forecast.data
    ? Math.min(100, (forecast.data.daysElapsed / forecast.data.daysInMonth) * 100)
    : 0;

  const noTraffic = !!o && o.requests === 0;

  return (
    <>
      <PageHeader title="Overview" subtitle="Last 30 days across your organization" />

      {noTraffic && (
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
          style={{
            borderColor: 'rgba(57,135,229,0.3)',
            background: 'linear-gradient(90deg, rgba(57,135,229,0.10), rgba(144,133,233,0.05))',
          }}
        >
          <div>
            <div className="text-sm font-semibold text-ink">
              No traffic yet — your gateway is ready.
            </div>
            <div className="mt-0.5 text-xs text-ink-2">
              Send a request to start seeing cost, usage, and latency here.
            </div>
          </div>
          <div className="flex gap-2">
            <Link to="/playground" className="btn-primary">
              Open Playground
            </Link>
            <Link to="/start" className="btn">
              Get Started
            </Link>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <Kpi
          label="Requests"
          value={o ? num(o.requests) : '—'}
          accent="#3987e5"
          spark={series.map((p) => p.requests)}
        />
        <Kpi
          label="Spend"
          value={o ? usdFromMicros(o.cost.amountMicros) : '—'}
          accent="#9085e9"
          spark={series.map((p) => p.costMicros)}
        />
        <Kpi
          label="Tokens"
          value={o ? num(o.totalTokens) : '—'}
          accent="#199e70"
          spark={series.map((p) => p.totalTokens)}
        />
        <Kpi
          label="Cache hit"
          value={o ? pct(o.cacheHitRate) : '—'}
          sub={o ? `${num(o.cacheHits)} hits` : undefined}
          accent="#3987e5"
        />
        <Kpi label="Avg latency" value={o ? ms(o.avgLatencyMs) : '—'} accent="#d95926" />
        <Kpi
          label="Error rate"
          value={o ? pct(o.errorRate) : '—'}
          sub={o ? `${num(o.errorCount)} errors` : undefined}
          accent="#d03b3b"
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card title="Spend over time" className="lg:col-span-2">
          <QueryState
            query={usage}
            isEmpty={!hasTraffic}
            empty="No traffic yet — send a request to POST /v1/chat."
          />
          {hasTraffic && (
            <ResponsiveContainer width="100%" height={280}>
              <AreaChart data={spend} margin={{ left: -12, right: 8, top: 10 }}>
                <defs>
                  <linearGradient id="spend" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3987e5" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#3987e5" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="period" tickFormatter={dayLabel} minTickGap={24} {...axisProps} />
                <YAxis {...axisProps} width={48} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelStyle={tooltipLabelStyle}
                  itemStyle={tooltipItemStyle}
                  labelFormatter={dayLabel}
                  formatter={(v: number) => [`$${v.toFixed(4)}`, 'spend']}
                  cursor={{ stroke: BORDER_STRONG }}
                />
                <Area
                  type="monotone"
                  dataKey="cost"
                  stroke="#3987e5"
                  fill="url(#spend)"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </Card>

        <Card title="This month">
          {forecast.data ? (
            <div className="space-y-5">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-ink-3">Month to date</div>
                <div className="mt-1 tnum text-2xl font-semibold text-ink">
                  {usdFromMicros(forecast.data.monthToDateMicros)}
                </div>
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-ink-3">
                  Projected ({forecast.data.month})
                </div>
                <div className="mt-1 tnum text-3xl font-semibold" style={{ color: '#9085e9' }}>
                  {usdFromMicros(forecast.data.projectedMicros)}
                </div>
              </div>
              <div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-hover">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${forecastPct}%`,
                      background: 'linear-gradient(90deg,#3987e5,#9085e9)',
                    }}
                  />
                </div>
                <div className="mt-2 text-xs text-ink-3">
                  Day {forecast.data.daysElapsed} of {forecast.data.daysInMonth} · run-rate
                  projection
                </div>
              </div>
            </div>
          ) : (
            <QueryState query={forecast} isEmpty empty="—" />
          )}
        </Card>
      </div>
    </>
  );
}
