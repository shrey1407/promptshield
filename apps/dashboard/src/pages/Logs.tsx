import { useMemo, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { ExplainResult, LogItem, RequestStatus } from '../lib/types';
import { ms, num, requestCost, shortDate } from '../lib/format';
import { useDebouncedValue } from '../lib/hooks';
import { Badge, Card, ExpandableRow, PageHeader, QueryState, StatusBadge } from '../components/ui';

// Only these are written to the request log; rate-limited/blocked live on the Security page.
const STATUSES: Array<'' | RequestStatus> = ['', 'success', 'cached', 'error', 'cancelled'];
const PAGE_SIZE = 25;

export function Logs() {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta() });
  const [provider, setProvider] = useState('');
  const [status, setStatus] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  // Each filter combination is its own cache entry, so a slow response (or a "Load more") for an
  // old filter can never land in the current list. The debounce coalesces rapid changes, e.g.
  // arrowing through a select.
  const selected = useMemo(() => ({ provider, status }), [provider, status]);
  const filters = useDebouncedValue(selected, 250);
  const logs = useInfiniteQuery({
    queryKey: ['logs', filters],
    queryFn: ({ pageParam, signal }) =>
      api.logs(
        {
          provider: filters.provider || undefined,
          status: filters.status || undefined,
          limit: PAGE_SIZE,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = useMemo(() => logs.data?.pages.flatMap((p) => p.items) ?? [], [logs.data]);
  const providers = (meta.data?.providers ?? []).map((p) => p.name);

  return (
    <>
      <PageHeader
        title="Logs"
        subtitle="Request log explorer — click a row for details and an AI explanation"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* The gateway matches provider exactly, so offer the known names rather than free text. */}
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              aria-label="Filter by provider"
              className="field"
            >
              <option value="">all providers</option>
              {providers.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Filter by status"
              className="field"
            >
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
        <QueryState query={logs} isEmpty={items.length === 0} empty="No matching requests." />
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
                    <ExpandableRow
                      key={r.correlation_id}
                      open={open}
                      onToggle={() => setOpenId(open ? null : r.correlation_id)}
                      colSpan={7}
                      detail={<LogDetail item={r} />}
                    >
                      <td className="whitespace-nowrap py-2.5">{shortDate(r.created_at)}</td>
                      <td className="py-2.5 text-ink">{r.provider}</td>
                      <td className="py-2.5 font-mono text-xs">{r.model}</td>
                      <td className="py-2.5">
                        <span className="flex items-center gap-1.5">
                          <StatusBadge status={r.status} />
                          {r.cache_hit && (
                            <Badge tone="info" dot={false}>
                              cache
                            </Badge>
                          )}
                        </span>
                      </td>
                      <td className="py-2.5 text-right tnum">{num(r.usage.totalTokens)}</td>
                      <td className="py-2.5 text-right tnum">{ms(r.latency_ms)}</td>
                      <td className="py-2.5 text-xs">
                        {r.error ? (
                          <span className="text-serious">{r.error.code}</span>
                        ) : (
                          <span className="text-ink-3" aria-hidden>
                            {open ? '▾' : '▸'}
                          </span>
                        )}
                      </td>
                    </ExpandableRow>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {logs.hasNextPage && (
          <div className="mt-4 text-center">
            <button
              onClick={() => void logs.fetchNextPage()}
              disabled={logs.isFetchingNextPage}
              className="btn-ghost disabled:opacity-50"
            >
              {logs.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </button>
          </div>
        )}
      </Card>
    </>
  );
}

function Field({
  label,
  value,
  mono,
  note,
}: {
  label: string;
  value: string;
  mono?: boolean;
  note?: ReactNode;
}) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-ink-3">{label}</div>
      <div className={`text-ink ${mono ? 'font-mono text-xs' : 'text-sm'}`}>
        {value}
        {note}
      </div>
    </div>
  );
}

/** Expanded view of one request: identifiers, tokens, cost, error, captured prompt, AI explanation. */
export function LogDetail({ item }: { item: LogItem }) {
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
      setErr(errorMessage(e));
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
        <Field
          label="Cost"
          value={requestCost(item.cost.amount, item.cost.currency)}
          note={
            item.pricing_unknown && (
              <span
                className="ml-1.5 rounded bg-surface-hover px-1.5 py-0.5 align-middle text-[10px] text-warning"
                title="This model isn't in the pricing catalog, so the gateway recorded $0 — not its real cost."
              >
                pricing unknown
              </span>
            )
          }
        />
        <Field label="Latency" value={ms(item.latency_ms)} />
        <Field label="Cache" value={item.cache_hit ? 'HIT' : 'miss'} />
      </div>

      {item.status === 'cancelled' && (
        <div className="mt-4 rounded-lg border border-line bg-surface-raised px-3 py-2 text-xs text-ink-2">
          The client disconnected mid-stream, so tokens and cost cover only what was generated
          before that.
        </div>
      )}

      {item.error && (
        <div
          className="mt-4 rounded-lg border p-3"
          style={{ borderColor: 'rgba(208,59,59,0.35)', background: 'rgba(208,59,59,0.06)' }}
        >
          <div className="flex items-center gap-2 text-xs">
            <Badge tone="critical" dot={false}>
              {item.error.type}
            </Badge>
            <span className="font-mono text-ink-3">{item.error.code}</span>
          </div>
          {item.error.message && (
            <div className="mt-2 text-sm text-ink-2">{item.error.message}</div>
          )}
        </div>
      )}

      {item.prompt || item.response ? (
        <div className="mt-4 space-y-3">
          {item.prompt && item.prompt.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10px] uppercase tracking-wide text-ink-3">Prompt</div>
              <div className="space-y-1.5">
                {item.prompt.map((m, i) => (
                  <div key={i} className="rounded-lg border border-line bg-surface-raised p-2.5">
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-accent">
                      {m.role}
                    </div>
                    <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink-2">
                      {m.content}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {item.response && (
            <div>
              <div className="mb-1.5 text-[10px] uppercase tracking-wide text-ink-3">Response</div>
              <div className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-raised p-2.5 text-[13px] leading-relaxed text-ink">
                {item.response}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 rounded-lg border border-line bg-surface-raised px-3 py-2 text-xs text-ink-3">
          Prompt &amp; response not captured. Set{' '}
          <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">LOG_PROMPTS=true</code> on
          the gateway to record them here (stores prompt content).
        </div>
      )}

      {(item.error || item.status === 'error') && (
        <div className="mt-4">
          <button onClick={explain} disabled={busy} className="btn-primary disabled:opacity-50">
            {busy ? 'Asking AI…' : '✨ Explain with AI'}
          </button>

          {err && (
            <div
              role="alert"
              className="mt-3 rounded-lg border p-3 text-sm"
              style={{
                borderColor: 'rgba(208,59,59,0.35)',
                background: 'rgba(208,59,59,0.06)',
                color: '#f26d6d',
              }}
            >
              {err}
            </div>
          )}
          {result && (
            <div className="mt-3 rounded-lg border border-line bg-surface-raised p-4">
              <div className="whitespace-pre-wrap text-sm leading-relaxed text-ink">
                {result.explanation}
              </div>
              <div className="mt-2 text-[11px] text-ink-3">
                Explained by {result.via.provider} · {result.via.model}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
