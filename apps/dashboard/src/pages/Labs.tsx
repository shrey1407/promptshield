import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import { ms, pct, usdFromMicros } from '../lib/format';
import { Card, PageHeader, QueryState } from '../components/ui';

const BENCH_TARGETS = [
  { provider: 'mock', model: 'mock-1' },
  { provider: 'openai', model: 'gpt-4o-mini' },
  { provider: 'anthropic', model: 'claude-haiku-5-5' },
  { provider: 'deepseek', model: 'deepseek-flash' },
  { provider: 'groq', model: 'llama-3.1-8b-instant' },
];

function passColor(rate: number): string {
  if (rate >= 0.99) return '#4ade80';
  if (rate >= 0.5) return '#fab219';
  return '#f26d6d';
}

export function Labs() {
  const qc = useQueryClient();
  const scorecards = useQuery({ queryKey: ['scorecards'], queryFn: () => api.scorecards() });
  const prompts = useQuery({ queryKey: ['prompts'], queryFn: () => api.prompts() });
  const runEval = useMutation({
    mutationFn: () => api.runEval(BENCH_TARGETS),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['scorecards'] }),
    onError: (e) => alert(`Couldn't run benchmark: ${errorMessage(e)}`),
  });
  const cards = scorecards.data ?? [];
  const templates = prompts.data ?? [];

  return (
    <>
      <PageHeader
        title="Labs"
        subtitle="LLM evaluation, provider scorecards & prompt A/B templates"
        actions={
          <button
            onClick={() => runEval.mutate()}
            disabled={runEval.isPending}
            className="btn-primary disabled:opacity-50"
          >
            {runEval.isPending ? 'Running benchmark…' : 'Run benchmark'}
          </button>
        }
      />

      <Card title="Provider scorecards" className="mb-4">
        <QueryState
          query={scorecards}
          isEmpty={cards.length === 0}
          empty="No runs yet — click “Run benchmark”."
        />
        {cards.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                  <th className="pb-2 font-medium">Provider</th>
                  <th className="pb-2 font-medium">Model</th>
                  <th className="pb-2 text-right font-medium">Pass rate</th>
                  <th className="pb-2 text-right font-medium">Avg latency</th>
                  <th className="pb-2 text-right font-medium">Avg cost</th>
                </tr>
              </thead>
              <tbody className="text-ink-2">
                {cards.map((c) => (
                  <tr key={c.id} className="border-t border-line transition hover:bg-surface-hover">
                    <td className="py-2.5 font-medium text-ink">{c.provider}</td>
                    <td className="py-2.5 font-mono text-xs">{c.model}</td>
                    <td className="py-2.5 text-right">
                      <span
                        className="inline-flex items-center gap-2 tnum font-semibold"
                        style={{ color: passColor(c.passRate) }}
                      >
                        <span className="h-1.5 w-14 overflow-hidden rounded-full bg-surface-hover">
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${c.passRate * 100}%`,
                              background: passColor(c.passRate),
                            }}
                          />
                        </span>
                        {pct(c.passRate)}
                      </span>
                    </td>
                    <td className="py-2.5 text-right tnum">{ms(c.avgLatencyMs)}</td>
                    <td className="py-2.5 text-right tnum">{usdFromMicros(c.avgCostMicros)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Prompt templates (A/B)">
        <QueryState
          query={prompts}
          isEmpty={templates.length === 0}
          empty="No templates. Create one via POST /api/prompts."
        />
        {templates.length > 0 && (
          <div className="space-y-2">
            {templates.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between rounded-lg border border-line bg-surface-raised px-3.5 py-2.5 text-sm"
              >
                <span className="font-medium text-ink">{t.name}</span>
                <span className="flex gap-1.5">
                  {t.variants.map((v) => (
                    <span
                      key={v.id}
                      className="rounded-md bg-surface-hover px-2 py-0.5 text-xs text-ink-2"
                    >
                      {v.label} <span className="text-ink-3">· w{v.weight}</span>
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}
