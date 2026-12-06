import { useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { CompareResult, CompareCandidate } from '../lib/types';
import { Badge, Card, PageHeader, StateBlock } from '../components/ui';
import { ms } from '../lib/format';

interface Target {
  provider: string;
  model: string;
}

function money(micros: number): string {
  const amount = micros / 1_000_000;
  if (amount === 0) return '$0';
  if (amount < 0.01) return `$${amount.toFixed(6)}`;
  return `$${amount.toFixed(4)}`;
}

const ref = (c: { provider: string; model: string }) => `${c.provider}/${c.model}`;

export function Compare() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta() });
  const providers = meta.data?.providers ?? [];
  const defaultProvider = meta.data?.defaultProvider;

  const [rows, setTargets] = useState<Target[]>([
    { provider: '', model: '' },
    { provider: '', model: '' },
  ]);
  // Row 1 shows the gateway's default provider (known once /api/meta loads) until the user picks
  // one — derived at render time rather than copied into state by an effect.
  const targets = useMemo(
    () =>
      rows.map((t, i) =>
        i === 0 && !t.provider && defaultProvider ? { ...t, provider: defaultProvider } : t,
      ),
    [rows, defaultProvider],
  );

  // Live model discovery per selected provider — the provider's REAL model list (OpenRouter's ~300+
  // with a catalog fallback), not just the ~2 curated catalog entries. One query per distinct provider.
  const distinctProviders = useMemo(
    () => [...new Set(targets.map((t) => t.provider).filter(Boolean))],
    [targets],
  );
  const liveQueries = useQueries({
    queries: distinctProviders.map((p) => ({
      queryKey: ['models-live', p],
      queryFn: () => api.modelsLive(p),
      staleTime: 5 * 60_000,
    })),
  });
  type Pricing = { inputPer1kMicros: number; outputPer1kMicros: number; currency: string };
  const modelsByProvider: Record<
    string,
    { ids: string[]; source?: string; priceById: Record<string, Pricing> }
  > = {};
  distinctProviders.forEach((p, i) => {
    const d = liveQueries[i]?.data;
    const priceById: Record<string, Pricing> = {};
    for (const m of d?.models ?? []) {
      if (m.pricing) {
        priceById[m.id] = {
          inputPer1kMicros: m.pricing.input_per_1k_micros,
          outputPer1kMicros: m.pricing.output_per_1k_micros,
          currency: m.pricing.currency,
        };
      }
    }
    modelsByProvider[p] = { ids: (d?.models ?? []).map((m) => m.id), source: d?.source, priceById };
  });
  const [system, setSystem] = useState('');
  const [prompt, setPrompt] = useState('Explain what an AI gateway does in two sentences.');
  const [samples, setSamples] = useState(3);
  const [temperature, setTemperature] = useState(0);
  const [summarize, setSummarize] = useState(true);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CompareResult | null>(null);

  const setTarget = (i: number, patch: Partial<Target>) =>
    setTargets((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const addTarget = () =>
    setTargets((ts) =>
      ts.length >= 6 ? ts : [...ts, { provider: defaultProvider ?? '', model: '' }],
    );
  const removeTarget = (i: number) => setTargets((ts) => ts.filter((_, j) => j !== i));

  const validTargets = targets.filter((t) => t.provider && t.model.trim());

  const run = async () => {
    if (validTargets.length < 2) {
      setError('Pick at least 2 provider + model targets to compare.');
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const messages = [
        ...(system.trim() ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: prompt },
      ];
      // Attach the live-discovered pricing per target so cost is exact even for models the provider's
      // static catalog doesn't list (e.g. OpenRouter's).
      const targetsWithPricing = validTargets.map((t) => {
        const pricing = modelsByProvider[t.provider]?.priceById[t.model.trim()];
        return { provider: t.provider, model: t.model.trim(), ...(pricing ? { pricing } : {}) };
      });
      const res = await api.compare({
        messages,
        targets: targetsWithPricing,
        samples,
        params: { temperature },
        summarize,
      });
      setResult(res);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Compare providers"
        subtitle="Run the same prompt across providers — measured latency, cost, and tokens, plus an AI summary to help you decide."
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* Results (left / main) */}
        <div className="order-2 space-y-4 lg:order-1">
          {error && (
            <Card>
              <StateBlock tone="error" label={error} />
            </Card>
          )}
          {!result && !error && (
            <Card>
              <StateBlock
                label={
                  busy
                    ? `Running ${validTargets.length} providers × ${samples} samples…`
                    : 'Configure targets on the right, then Run comparison.'
                }
              />
            </Card>
          )}
          {result && <Results result={result} />}
        </div>

        {/* Config (right / sidebar) */}
        <div className="order-1 lg:order-2">
          <Card className="lg:sticky lg:top-4">
            <div className="space-y-4">
              <Field label="Prompt">
                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  rows={4}
                  className="field w-full resize-y"
                  placeholder="The prompt to send to every provider…"
                />
              </Field>
              <details className="text-xs text-ink-3">
                <summary className="cursor-pointer select-none">System prompt (optional)</summary>
                <textarea
                  value={system}
                  onChange={(e) => setSystem(e.target.value)}
                  rows={2}
                  aria-label="System prompt"
                  className="field mt-2 w-full resize-y"
                />
              </details>

              <div>
                <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-3">
                  Providers to compare
                </div>
                <div className="space-y-2">
                  {targets.map((t, i) => {
                    const md = modelsByProvider[t.provider];
                    return (
                      <div key={i}>
                        <div className="flex items-center gap-1.5">
                          <select
                            value={t.provider}
                            // A model id belongs to one provider, so switching providers clears it.
                            onChange={(e) => setTarget(i, { provider: e.target.value, model: '' })}
                            aria-label={`Provider ${i + 1}`}
                            className="field w-[42%] py-1.5 text-xs"
                          >
                            <option value="">provider…</option>
                            {providers.map((p) => (
                              <option key={p.name} value={p.name}>
                                {p.name}
                                {p.configured ? '' : ' (no key)'}
                              </option>
                            ))}
                          </select>
                          <input
                            value={t.model}
                            onChange={(e) => setTarget(i, { model: e.target.value })}
                            list={`cmp-models-${t.provider}`}
                            placeholder="model id"
                            aria-label={`Model ${i + 1}`}
                            className="field flex-1 py-1.5 text-xs"
                          />
                          <button
                            onClick={() => removeTarget(i)}
                            disabled={targets.length <= 2}
                            className="px-1 text-ink-3 transition hover:text-ink disabled:opacity-30"
                            title="Remove"
                            aria-label={`Remove provider ${i + 1}`}
                          >
                            ✕
                          </button>
                        </div>
                        {t.provider && md && (
                          <div className="mt-0.5 pl-[42%] text-[10px] text-ink-3">
                            {md.ids.length} model{md.ids.length === 1 ? '' : 's'} ·{' '}
                            {md.source ?? 'catalog'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {/* One datalist per distinct provider (rows reference it by id) — the full live list. */}
                {distinctProviders.map((p) => (
                  <datalist key={p} id={`cmp-models-${p}`}>
                    {(modelsByProvider[p]?.ids ?? []).map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                ))}
                <button
                  onClick={addTarget}
                  disabled={targets.length >= 6}
                  className="mt-2 text-xs text-accent transition hover:underline disabled:opacity-40"
                >
                  + Add provider
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field label={`Samples · ${samples}`}>
                  <input
                    type="range"
                    min={1}
                    max={5}
                    value={samples}
                    onChange={(e) => setSamples(Number(e.target.value))}
                    className="w-full"
                  />
                </Field>
                <Field label={`Temperature · ${temperature}`}>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.1}
                    value={temperature}
                    onChange={(e) => setTemperature(Number(e.target.value))}
                    className="w-full"
                  />
                </Field>
              </div>

              <label className="flex items-center gap-2 text-xs text-ink-2">
                <input
                  type="checkbox"
                  checked={summarize}
                  onChange={(e) => setSummarize(e.target.checked)}
                />
                AI summary + recommendation
              </label>

              <button
                onClick={run}
                disabled={busy || validTargets.length < 2}
                className="btn-primary w-full justify-center disabled:opacity-50"
              >
                {busy ? 'Running…' : `Run comparison (${validTargets.length})`}
              </button>
              <p className="text-[11px] leading-relaxed text-ink-3">
                Runs {samples} real request{samples > 1 ? 's' : ''} per provider (bypasses cache for
                accurate latency) — this uses provider credits. Temperature 0 keeps it a fair,
                repeatable contest.
              </p>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-3">
        {label}
      </span>
      {children}
    </label>
  );
}

function Results({ result }: { result: CompareResult }) {
  const { results, winners, summary, summaryVia } = result;
  return (
    <>
      {(winners.fastest || winners.cheapest) && (
        <div className="flex flex-wrap gap-2">
          {winners.fastest && (
            <Badge tone="info" dot={false}>
              ⚡ Fastest · {winners.fastest}
            </Badge>
          )}
          {winners.cheapest && (
            <Badge tone="good" dot={false}>
              💰 Cheapest · {winners.cheapest}
            </Badge>
          )}
        </div>
      )}

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                <th className="pb-2 font-medium">Provider / Model</th>
                <th className="pb-2 font-medium">Avg latency</th>
                <th className="pb-2 font-medium">Cost / call</th>
                <th className="pb-2 font-medium">Tokens</th>
                <th className="pb-2 font-medium">Tok/s</th>
              </tr>
            </thead>
            <tbody className="text-ink-2">
              {results.map((c) => (
                <Row
                  key={ref(c)}
                  c={c}
                  fastest={winners.fastest === ref(c)}
                  cheapest={winners.cheapest === ref(c)}
                />
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {summary && (
        <Card>
          <div className="mb-1 flex items-center gap-2">
            <h3 className="text-sm font-semibold text-ink">✨ AI summary</h3>
            {summaryVia && (
              <span className="text-[11px] text-ink-3">
                via {summaryVia.provider}/{summaryVia.model}
              </span>
            )}
          </div>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-2">{summary}</p>
        </Card>
      )}

      <Card title="Outputs (judge quality side by side)">
        <div className="grid gap-3 md:grid-cols-2">
          {results
            .filter((c) => c.ok)
            .map((c) => (
              <div key={ref(c)} className="rounded-lg border border-line bg-surface p-3">
                <div className="mb-1.5 text-xs font-medium text-ink">{ref(c)}</div>
                <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink-2">
                  {c.output}
                </pre>
              </div>
            ))}
        </div>
      </Card>
    </>
  );
}

function Row({
  c,
  fastest,
  cheapest,
}: {
  c: CompareCandidate;
  fastest: boolean;
  cheapest: boolean;
}) {
  if (!c.ok) {
    return (
      <tr className="border-t border-line">
        <td className="py-2.5 text-ink">{ref(c)}</td>
        <td colSpan={4} className="py-2.5">
          <Badge tone="critical" dot={false}>
            failed
          </Badge>{' '}
          <span className="text-xs text-ink-3">{c.error?.slice(0, 120)}</span>
        </td>
      </tr>
    );
  }
  return (
    <tr className="border-t border-line">
      <td className="py-2.5 text-ink">
        {ref(c)}
        {c.error && (
          <span className="ml-2 text-[11px] text-warning" title={c.error}>
            ⚠ partial
          </span>
        )}
      </td>
      <td className="py-2.5">
        <span className={fastest ? 'font-semibold text-good' : ''}>{ms(c.latency.avgMs)}</span>
        <span className="ml-1 text-[11px] text-ink-3">
          ({ms(c.latency.minMs)}–{ms(c.latency.maxMs)})
        </span>
      </td>
      <td className={`py-2.5 ${cheapest ? 'font-semibold text-good' : ''}`}>
        {money(c.cost.avgMicros)}
      </td>
      <td className="py-2.5 text-ink-2">
        {c.tokens.total}
        <span className="text-[11px] text-ink-3">
          {' '}
          ({c.tokens.prompt}+{c.tokens.completion})
        </span>
      </td>
      <td className="py-2.5 text-ink-2">{c.tokensPerSec || '—'}</td>
    </tr>
  );
}
