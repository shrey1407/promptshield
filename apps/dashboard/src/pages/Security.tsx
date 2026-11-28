import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { shortDate } from '../lib/format';
import { Badge, Card, PageHeader, StateBlock, type Tone } from '../components/ui';
import type { LearnedThresholdItem } from '../lib/types';

const ACTION_TONE: Record<string, Tone> = { block: 'critical', redact: 'warning', log: 'neutral' };
const SEV_TONE: Record<string, Tone> = { high: 'critical', medium: 'warning', low: 'neutral' };

export function Security() {
  const qc = useQueryClient();
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api.meta(), retry: false });
  const events = useQuery({ queryKey: ['security'], queryFn: () => api.securityEvents() });
  const adaptive = !!meta.data?.features.security.fusionAdaptive;
  const thresholds = useQuery({
    queryKey: ['learnedThresholds'],
    queryFn: () => api.learnedThresholds(),
    enabled: adaptive,
  });
  const rows = events.data ?? [];
  const [openId, setOpenId] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<Record<string, string>>({});

  const feedback = useMutation({
    mutationFn: ({ id, label }: { id: string; label: 'tp' | 'fp' }) => api.securityFeedback(id, label),
    onSuccess: (res, vars) => {
      setFeedbackMsg((m) => ({
        ...m,
        [vars.id]: `Recorded. ${res.category} threshold → ${res.value.toFixed(2)} (${res.samples} label${res.samples === 1 ? '' : 's'})`,
      }));
      qc.invalidateQueries({ queryKey: ['learnedThresholds'] });
    },
    onError: (e) => alert(`Couldn't record feedback: ${(e as Error).message}`),
  });

  return (
    <>
      <PageHeader
        title="Security"
        subtitle="Detected PII, secrets, and prompt-injection attempts — click a row to see the offending prompt"
      />

      {adaptive && <ThresholdsPanel items={thresholds.data ?? []} />}

      <Card>
        {events.isError && <StateBlock tone="error" label={(events.error as Error).message} />}
        {!events.isError && rows.length === 0 && (
          <StateBlock label={events.isLoading ? 'Loading…' : 'No security events — clean traffic.'} />
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-ink-3">
                  <th className="pb-2 font-medium">Time</th>
                  <th className="pb-2 font-medium">Action</th>
                  <th className="pb-2 font-medium">Severity</th>
                  <th className="pb-2 font-medium">Categories</th>
                  <th className="pb-2 font-medium">Provider</th>
                  <th className="pb-2 font-medium">Correlation</th>
                </tr>
              </thead>
              <tbody className="text-ink-2">
                {rows.map((e) => {
                  const open = openId === e.id;
                  return (
                    <Fragment key={e.id}>
                      <tr
                        onClick={() => setOpenId(open ? null : e.id)}
                        className="cursor-pointer border-t border-line transition hover:bg-surface-hover"
                      >
                        <td className="whitespace-nowrap py-2.5">{shortDate(e.createdAt)}</td>
                        <td className="py-2.5"><Badge tone={ACTION_TONE[e.action] ?? 'neutral'}>{e.action}</Badge></td>
                        <td className="py-2.5"><Badge tone={SEV_TONE[e.severity] ?? 'neutral'} dot={false}>{e.severity}</Badge></td>
                        <td className="py-2.5 text-ink">{e.categories.map((c) => c.category).join(', ')}</td>
                        <td className="py-2.5">{e.provider}</td>
                        <td className="py-2.5 font-mono text-xs text-ink-3">{e.correlationId.slice(0, 14)}…</td>
                      </tr>
                      {open && (
                        <tr className="border-t border-line bg-surface-raised/40">
                          <td colSpan={6} className="px-1 py-3">
                            <SecurityDetail
                              sample={e.sample}
                              categories={e.categories}
                              correlationId={e.correlationId}
                              createdAt={e.createdAt}
                              adaptive={adaptive}
                              fusedScore={e.fusedScore}
                              topCategory={e.topCategory}
                              feedbackMsg={feedbackMsg[e.id]}
                              pending={feedback.isPending}
                              onFeedback={(label) => feedback.mutate({ id: e.id, label })}
                            />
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
      </Card>
    </>
  );
}

/** Adaptive-threshold panel — shows the per-category redact thresholds the feedback loop has learned. */
function ThresholdsPanel({ items }: { items: LearnedThresholdItem[] }) {
  const qc = useQueryClient();
  const reset = useMutation({
    mutationFn: (category: string) => api.resetThreshold(category),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['learnedThresholds'] }),
    onError: (e) => alert(`Couldn't reset: ${(e as Error).message}`),
  });
  return (
    <Card className="mb-4">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-sm font-semibold text-ink">Adaptive redact thresholds</h3>
        <Badge tone="info" dot={false}>learning</Badge>
      </div>
      <p className="mb-3 text-xs text-ink-3">
        Learned per category from your ✅ / ❌ labels below. A ❌ false-positive raises the bar
        (redact less); a barely-caught ✅ lowers it (stay sensitive). High-risk categories are capped
        so they can never be tuned to ignore a real secret.
      </p>
      {items.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface-raised px-3 py-2 text-xs text-ink-3">
          No feedback yet — label events below to tune thresholds. Until then the static default applies.
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {items.map((t) => (
            <div
              key={t.category}
              className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs"
            >
              <span className="font-medium text-ink">{t.category}</span>
              <span className="font-mono text-ink-2">{t.effective.toFixed(2)}</span>
              <span className="text-ink-3">
                {t.applied ? `${t.samples} labels` : `warming up (${t.samples})`}
              </span>
              <button
                onClick={() => reset.mutate(t.category)}
                disabled={reset.isPending}
                className="ml-1 text-ink-3 transition hover:text-ink disabled:opacity-40"
                title="Reset to default (owner only)"
              >
                ↺
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function SecurityDetail({
  sample,
  categories,
  correlationId,
  createdAt,
  adaptive,
  fusedScore,
  topCategory,
  feedbackMsg,
  pending,
  onFeedback,
}: {
  sample?: string | null;
  categories: Array<{ category: string; count: number }>;
  correlationId: string;
  createdAt: string;
  adaptive: boolean;
  fusedScore?: number | null;
  topCategory?: string | null;
  feedbackMsg?: string;
  pending: boolean;
  onFeedback: (label: 'tp' | 'fp') => void;
}) {
  const canRate = adaptive && fusedScore != null && !!topCategory;
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {categories.map((c) => (
          <Badge key={c.category} tone={c.category === 'prompt_injection' ? 'critical' : 'warning'} dot={false}>
            {c.category}{c.count > 1 ? ` ×${c.count}` : ''}
          </Badge>
        ))}
        <span className="ml-auto font-mono text-[11px] text-ink-3">{correlationId}</span>
      </div>

      <div className="mb-1.5 text-[10px] uppercase tracking-wide text-ink-3">Offending prompt (secrets & PII masked)</div>
      {sample ? (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-3 text-[13px] leading-relaxed" style={{ borderColor: 'rgba(208,59,59,0.3)', background: 'rgba(208,59,59,0.05)', color: 'var(--ink)' }}>{sample}</pre>
      ) : (
        <div className="rounded-lg border border-line bg-surface-raised px-3 py-2 text-xs text-ink-3">
          Sample not captured. Ensure <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">SECURITY_STORE_SAMPLE=true</code> on the gateway.
        </div>
      )}

      {canRate && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <span className="text-[11px] text-ink-3">
            Was this correct? Tunes <span className="font-medium text-ink-2">{topCategory}</span>{' '}
            (risk {fusedScore!.toFixed(2)}).
          </span>
          {feedbackMsg ? (
            <span className="text-[11px] text-emerald-400">{feedbackMsg}</span>
          ) : (
            <>
              <button
                onClick={() => onFeedback('tp')}
                disabled={pending}
                className="rounded-md border border-line px-2.5 py-1 text-xs text-ink-2 transition hover:border-emerald-500/50 hover:text-ink disabled:opacity-40"
              >
                ✅ Correct
              </button>
              <button
                onClick={() => onFeedback('fp')}
                disabled={pending}
                className="rounded-md border border-line px-2.5 py-1 text-xs text-ink-2 transition hover:border-red-500/50 hover:text-ink disabled:opacity-40"
              >
                ❌ False positive
              </button>
            </>
          )}
        </div>
      )}

      <div className="mt-2 text-[11px] text-ink-3">{new Date(createdAt).toLocaleString()}</div>
    </div>
  );
}
