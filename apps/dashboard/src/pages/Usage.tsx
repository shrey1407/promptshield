import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { dayLabel, num } from '../lib/format';
import { useDailyUsage } from '../lib/usage';
import {
  GRID,
  INK_2,
  axisProps,
  cursorFill,
  tooltipItemStyle,
  tooltipLabelStyle,
  tooltipStyle,
} from '../lib/chart-theme';
import { Card, PageHeader, QueryState } from '../components/ui';

export function Usage() {
  const usage = useDailyUsage();
  const points = usage.data?.points ?? []; // days with traffic
  const series = usage.data?.series ?? []; // every day in range, zero-filled for the charts
  const hasTraffic = points.length > 0;

  return (
    <>
      <PageHeader title="Usage" subtitle="Requests and token consumption over the last 30 days" />

      {(usage.isError || !hasTraffic) && (
        <Card className="mb-4">
          <QueryState query={usage} isEmpty={!hasTraffic} empty="No usage in range yet." />
        </Card>
      )}

      {hasTraffic && (
        <div className="space-y-4">
          <Card title="Requests per day">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={series} margin={{ left: -12, right: 8, top: 8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="period" tickFormatter={dayLabel} minTickGap={24} {...axisProps} />
                <YAxis {...axisProps} width={44} allowDecimals={false} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelStyle={tooltipLabelStyle}
                  itemStyle={tooltipItemStyle}
                  labelFormatter={dayLabel}
                  cursor={cursorFill}
                />
                <Bar dataKey="requests" fill="#3987e5" radius={[4, 4, 0, 0]} maxBarSize={38} />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card title="Tokens per day">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={series} margin={{ left: -12, right: 8, top: 8 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="period" tickFormatter={dayLabel} minTickGap={24} {...axisProps} />
                <YAxis {...axisProps} width={52} allowDecimals={false} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelStyle={tooltipLabelStyle}
                  itemStyle={tooltipItemStyle}
                  labelFormatter={dayLabel}
                />
                <Legend wrapperStyle={{ fontSize: 12, color: INK_2 }} iconType="plainline" />
                <Line
                  type="monotone"
                  dataKey="promptTokens"
                  name="prompt"
                  stroke="#3987e5"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
                <Line
                  type="monotone"
                  dataKey="completionTokens"
                  name="completion"
                  stroke="#d95926"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </Card>

          <Card title="Daily breakdown">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                    <th className="pb-2 font-medium">Date</th>
                    <th className="pb-2 text-right font-medium">Requests</th>
                    <th className="pb-2 text-right font-medium">Prompt</th>
                    <th className="pb-2 text-right font-medium">Completion</th>
                    <th className="pb-2 text-right font-medium">Cache hits</th>
                  </tr>
                </thead>
                <tbody className="text-ink-2">
                  {points.map((p) => (
                    <tr
                      key={p.period}
                      className="border-t border-line transition hover:bg-surface-hover"
                    >
                      <td className="py-2.5 text-ink">{p.period}</td>
                      <td className="py-2.5 text-right tnum">{num(p.requests)}</td>
                      <td className="py-2.5 text-right tnum">{num(p.promptTokens)}</td>
                      <td className="py-2.5 text-right tnum">{num(p.completionTokens)}</td>
                      <td className="py-2.5 text-right tnum">{num(p.cacheHits)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
