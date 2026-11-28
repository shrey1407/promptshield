import { Fragment, useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { ExplainResult, LogItem } from '../lib/types';
import { ms, num, shortDate } from '../lib/format';
import { Badge, Card, PageHeader, StateBlock, StatusBadge } from '../components/ui';

// Only these are written to the request log; rate-limited/blocked live on the Security page.
const STATUSES = ['', 'success', 'cached', 'error'];

function money(amount: number): string {
  if (amount === 0) return '$0.00';
  if (amount < 0.01) return `$${amount.toFixed(6)}`;
  return `$${amount.toFixed(4)}`;
}

export function Logs() {
  const [provider, setProvider] = useState('');
  const [status, setStatus] = useState('');
  const [items, setItems] = useState<LogItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(
    async (reset: boolean) => {
      setLoading(true);
      try {
        const page = await api.logs({
          provider: provider || undefined,
          status: status || undefined,
          limit: 25,
          cursor: reset ? undefined : cursor ?? undefined,
        });
        setItems((prev) => (reset ? page.items : [...prev, ...page.items]));
        setCursor(page.next_cursor);
        setError('');
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [provider, status, cursor],
  );

  useEffect(() => {
    void load(true);
    setOpenId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, status]);

  return (
    <>
      <PageHeader
        title="Logs"
        subtitle="Request log explorer — click a row for details and an AI explanation"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={provider}
              onChange={(e) => setProvider(e.target.value.trim())}
              placeholder="filter provider…"
              className="field w-44"
            />
            <select value={status} onChange={(e) => setStatus(e.target.value)} className="field">
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s === '' ? 'all statuses' : s}
                </option>
              ))}
            </select>
          </div>
        }
      />

      <Card>
        {error && <StateBlock tone="error" label={`Failed to load: ${error}`} />}
        {!error && items.length === 0 && <StateBlock label={loading ? 'Loading…' : 'No matching requests.'} />}
        {items.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                  <th className="pb-2 font-medium">Time</th>
                  <th className="pb-2 font-medium">Provider</th>
                  <th className="pb-2 font-medium">Model</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 text-right font-medium">Tokens</th>
                  <th className="pb-2 text-right font-medium">Latency</th>
                  <th className="pb-2 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="text-ink-2">
                {items.map((r) => {
                  const open = openId === r.correlation_id;
                  return (
                    <Fragment key={r.correlation_id}>
                      <tr
                        onClick={() => setOpenId(open ? null : r.correlation_id)}
                        className="cursor-pointer border-t border-line transition hover:bg-surface-hover"
                      >
                        <td className="whitespace-nowrap py-2.5">{shortDate(r.created_at)}</td>
                        <td className="py-2.5 text-ink">{r.provider}</td>
                        <td className="py-2.5 font-mono text-xs">{r.model}</td>
                        <td className="py-2.5">
                          <span className="flex items-center gap-1.5">
                            <StatusBadge status={r.status} />
                            {r.cache_hit && <Badge tone="info" dot={false}>cache</Badge>}
                          </span>
                        </td>
                        <td className="py-2.5 text-right tnum">{num(r.usage.totalTokens)}</td>
                        <td className="py-2.5 text-right tnum">{ms(r.latency_ms)}</td>
                        <td className="py-2.5 text-xs">
                          {r.error ? (
                            <span className="text-serious">{r.error.code}</span>
                          ) : (
                            <span className="text-ink-3">{open ? '▾' : '▸'}</span>
                          )}
                        </td>
                      </tr>
                      {open && (
                        <tr className="border-t border-line bg-surface-raised/40">
                          <td colSpan={7} className="px-1 py-3">
                            <LogDetail item={r} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {cursor && (
          <div className="mt-4 text-center">
            <button onClick={() => void load(false)} disabled={loading} className="btn-ghost disabled:opacity-50">
              {loading ? 'Loading…' : 'Load more'}
            </button>
          </div>
        )}
      </Card>
    </>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-ink-3">{label}</div>
      <div className={`text-ink ${mono ? 'font-mono text-xs' : 'text-sm'}`}>{value}</div>
    </div>
  );
}

function LogDetail({ item }: { item: LogItem }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ExplainResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const explain = async () => {
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      const res = await api.explainLog({
        provider: item.provider,
        model: item.model,
        status: item.status,
        error: item.error,
      });
      setResult(res);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-4">
        <Field label="Correlation ID" value={item.correlation_id} mono />
        <Field label="Time" value={new Date(item.created_at).toLocaleString()} />
        <Field label="Provider · Model" value={`${item.provider} · ${item.model}`} />
        <Field label="Status" value={item.status} />
        <Field label="Prompt tokens" value={num(item.usage.promptTokens)} />
        <Field label="Completion tokens" value={num(item.usage.completionTokens)} />
        <Field label="Total tokens" value={num(item.usage.totalTokens)} />
        <Field label="Cost" value={`${money(item.cost.amount)} ${item.cost.currency}`} />
        <Field label="Latency" value={ms(item.latency_ms)} />
        <Field label="Cache" value={item.cache_hit ? 'HIT' : 'miss'} />
      </div>

      {item.error && (
        <div className="mt-4 rounded-lg border p-3" style={{ borderColor: 'rgba(208,59,59,0.35)', background: 'rgba(208,59,59,0.06)' }}>
          <div className="flex items-center gap-2 text-xs">
            <Badge tone="critical" dot={false}>{item.error.type}</Badge>
            <span className="font-mono text-ink-3">{item.error.code}</span>
          </div>
          {item.error.message && <div className="mt-2 text-sm text-ink-2">{item.error.message}</div>}
        </div>
      )}

      {(item.prompt || item.response) ? (
        <div className="mt-4 space-y-3">
          {item.prompt && item.prompt.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10px] uppercase tracking-wide text-ink-3">Prompt</div>
              <div className="space-y-1.5">
                {item.prompt.map((m, i) => (
                  <div key={i} className="rounded-lg border border-line bg-surface-raised p-2.5">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-accent">{m.role}</div>
                    <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink-2">{m.content}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {item.response && (
            <div>
              <div className="mb-1.5 text-[10px] uppercase tracking-wide text-ink-3">Response</div>
              <div className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-raised p-2.5 text-[13px] leading-relaxed text-ink">{item.response}</div>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 rounded-lg border border-line bg-surface-raised px-3 py-2 text-xs text-ink-3">
          Prompt &amp; response not captured. Set <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">LOG_PROMPTS=true</code> on the gateway to record them here (stores prompt content).
        </div>
      )}

      {(item.error || item.status === 'error') && (
        <div className="mt-4">
          <button onClick={explain} disabled={busy} className="btn-primary disabled:opacity-50">
            {busy ? 'Asking AI…' : '✨ Explain with AI'}
          </button>

          {err && (
            <div className="mt-3 rounded-lg border p-3 text-sm" style={{ borderColor: 'rgba(208,59,59,0.35)', background: 'rgba(208,59,59,0.06)', color: '#f26d6d' }}>
              {err}
            </div>
          )}
          {result && (
            <div className="mt-3 rounded-lg border border-line bg-surface-raised p-4">
              <div className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{result.explanation}</div>
              <div className="mt-2 text-[11px] text-ink-3">Explained by {result.via.provider} · {result.via.model}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
