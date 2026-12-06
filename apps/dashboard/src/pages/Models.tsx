import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import { Badge, Card, PageHeader, StateBlock } from '../components/ui';

function per1k(micros: number | undefined | null): string {
  if (micros == null) return '—';
  if (micros === 0) return 'free';
  // Fractions of a cent up to a couple cents — 4 decimals, trailing zeros trimmed.
  return `$${(micros / 1_000_000).toFixed(4).replace(/\.?0+$/, '')}`;
}

interface Row {
  id: string;
  provider: string;
  context_window?: number;
  pricing?: { input_per_1k_micros: number; output_per_1k_micros: number; currency: string } | null;
}

export function Models() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta() });
  const [provider, setProvider] = useState<string>('');

  // Default the filter to the gateway's default provider (live) once meta loads.
  const activeProvider = provider || meta.data?.defaultProvider || 'all';
  const isAll = activeProvider === 'all';

  // "all" → static catalog union (fast, no per-provider fetches). A provider → its live list.
  const catalog = useQuery({ queryKey: ['models'], queryFn: () => api.models(), enabled: isAll });
  const live = useQuery({
    queryKey: ['models-live', activeProvider],
    queryFn: () => api.modelsLive(activeProvider),
    staleTime: 5 * 60_000,
    enabled: !isAll && activeProvider !== '',
  });

  const loading = isAll ? catalog.isLoading : live.isLoading;
  const error = isAll ? catalog.error : live.error;
  const source = isAll ? 'catalog' : (live.data?.source ?? '');
  const rows: Row[] = isAll
    ? (catalog.data?.data ?? []).map((m) => ({
        id: m.id,
        provider: m.provider,
        context_window: m.context_window,
        pricing: m.pricing,
      }))
    : (live.data?.models ?? []).map((m) => ({
        id: m.id,
        provider: activeProvider,
        context_window: m.context_window,
        pricing: m.pricing,
      }));

  const providerNames = (meta.data?.providers ?? []).map((p) => p.name);

  return (
    <>
      <PageHeader
        title="Models"
        subtitle="Every model the gateway can route to, with context window and per-1K-token pricing."
        actions={
          <div className="flex items-center gap-2">
            {!loading && rows.length > 0 && (
              <Badge tone={source === 'live' ? 'good' : 'neutral'} dot={false}>
                {rows.length} · {source}
              </Badge>
            )}
            <select
              value={activeProvider}
              onChange={(e) => setProvider(e.target.value)}
              aria-label="Provider"
              className="field"
            >
              <option value="all">all (catalog)</option>
              {providerNames.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        }
      />

      <Card>
        {error && <StateBlock tone="error" label={errorMessage(error)} />}
        {rows.length === 0 && !error && <StateBlock label={loading ? 'Loading…' : 'No models.'} />}
        {rows.length > 0 && (
          <div className="max-h-[70vh] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface">
                <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                  <th className="pb-2 font-medium">Model</th>
                  <th className="pb-2 font-medium">Provider</th>
                  <th className="pb-2 text-right font-medium">Context</th>
                  <th className="pb-2 text-right font-medium">Input / 1K</th>
                  <th className="pb-2 text-right font-medium">Output / 1K</th>
                </tr>
              </thead>
              <tbody className="text-ink-2">
                {rows.map((m) => (
                  <tr
                    key={`${m.provider}:${m.id}`}
                    className="border-t border-line transition hover:bg-surface-hover"
                  >
                    <td className="py-2.5 font-mono text-[12.5px] text-ink">{m.id}</td>
                    <td className="py-2.5">{m.provider}</td>
                    <td className="py-2.5 text-right tnum">
                      {m.context_window ? m.context_window.toLocaleString() : '—'}
                    </td>
                    <td className="py-2.5 text-right tnum">
                      {per1k(m.pricing?.input_per_1k_micros)}
                    </td>
                    <td className="py-2.5 text-right tnum">
                      {per1k(m.pricing?.output_per_1k_micros)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-ink-3">
          {source === 'live'
            ? "Live from the provider's /models endpoint. Pricing as reported by the provider."
            : 'Static catalog defaults — pick a provider to load its live model list. Operators can override pricing per provider config.'}
        </p>
      </Card>
    </>
  );
}
