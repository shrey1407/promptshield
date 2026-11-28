import { useQuery } from '@tanstack/react-query';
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
import { api } from '../lib/api';
import { num } from '../lib/format';
import { axisProps, cursorFill, tooltipLabelStyle, tooltipStyle } from '../lib/charts';
import { Card, PageHeader, StateBlock } from '../components/ui';

export function Usage() {
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api.usage({}) });
  const data = usage.data ?? [];

  return (
    <>
      <PageHeader title="Usage" subtitle="Requests and token consumption over time" />

      {data.length === 0 ? (
        <Card>
          <StateBlock label={usage.isLoading ? 'Loading…' : 'No usage in range yet.'} />
        </Card>
      ) : (
        <div className="space-y-4">
          <Card title="Requests per day">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={data} margin={{ left: -12, right: 8, top: 8 }}>
                <CartesianGrid stroke="var(--grid)" vertical={false} />
                <XAxis dataKey="period" {...axisProps} />
                <YAxis {...axisProps} width={44} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={tooltipLabelStyle} itemStyle={{ color: 'var(--ink-2)' }} cursor={cursorFill} />
                <Bar dataKey="requests" fill="#3987e5" radius={[4, 4, 0, 0]} maxBarSize={38} />
              </BarChart>
            </ResponsiveContainer>
          </Card>

          <Card title="Tokens per day">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={data} margin={{ left: -12, right: 8, top: 8 }}>
                <CartesianGrid stroke="var(--grid)" vertical={false} />
                <XAxis dataKey="period" {...axisProps} />
                <YAxis {...axisProps} width={52} />
                <Tooltip contentStyle={tooltipStyle} labelStyle={tooltipLabelStyle} itemStyle={{ color: 'var(--ink-2)' }} />
                <Legend wrapperStyle={{ fontSize: 12, color: 'var(--ink-2)' }} iconType="plainline" />
                <Line type="monotone" dataKey="promptTokens" name="prompt" stroke="#3987e5" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                <Line type="monotone" dataKey="completionTokens" name="completion" stroke="#d95926" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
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
                  {data.map((p) => (
                    <tr key={p.period} className="border-t border-line transition hover:bg-surface-hover">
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
