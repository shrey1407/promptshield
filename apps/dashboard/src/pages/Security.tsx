import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api, errorMessage } from '../lib/api';
import { shortDate } from '../lib/format';
import { Badge, Card, ExpandableRow, PageHeader, QueryState, type Tone } from '../components/ui';
import type { LearnedThresholdItem, SecurityEventItem } from '../lib/types';

const ACTION_TONE: Record<string, Tone> = { block: 'critical', redact: 'warning', log: 'neutral' };
const SEV_TONE: Record<string, Tone> = { high: 'critical', medium: 'warning', low: 'neutral' };

type Label = 'tp' | 'fp';
/** Outcome of labelling one event, shown in its detail panel. */
type FeedbackNote = { tone: 'ok' | 'muted' | 'error'; text: string };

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
  const [notes, setNotes] = useState<Record<string, FeedbackNote>>({});
  const note = (id: string, n: FeedbackNote) => setNotes((m) => ({ ...m, [id]: n }));

  const feedback = useMutation({
    mutationFn: ({ id, label }: { id: string; label: Label }) => api.securityFeedback(id, label),
    onSuccess: (res, { id }) => {
      note(id, {
        tone: 'ok',
        text: `Recorded. ${res.category} threshold → ${res.value.toFixed(2)} (${res.samples} label${res.samples === 1 ? '' : 's'})`,
      });
      void qc.invalidateQueries({ queryKey: ['learnedThresholds'] });
    },
    onError: (e, { id }) => {
      // The gateway accepts one label per user per event; a repeat (e.g. after a reload) is a 409.
      if (e instanceof ApiError && e.code === 'ALREADY_LABELLED') {
        note(id, { tone: 'muted', text: 'Already labelled — your earlier label stands.' });
      } else {
        note(id, { tone: 'error', text: `Couldn't record feedback: ${errorMessage(e)}` });
      }
    },
  });

  return (
    <>
      <PageHeader
        title="Security"
        subtitle="Detected PII, secrets, and prompt-injection attempts — click a row to see the offending prompt"
      />

      {adaptive && <ThresholdsPanel items={thresholds.data ?? []} />}

      <Card>
        <QueryState
          query={events}
          isEmpty={rows.length === 0}
          empty="No security events — clean traffic."
        />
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
                    <ExpandableRow
                      key={e.id}
                      open={open}
                      onToggle={() => setOpenId(open ? null : e.id)}
                      colSpan={6}
                      detail={
                        <SecurityDetail
                          event={e}
                          adaptive={adaptive}
                          note={notes[e.id]}
                          pending={feedback.isPending && feedback.variables?.id === e.id}
                          onFeedback={(label) => feedback.mutate({ id: e.id, label })}
                        />
                      }
                    >
                      <td className="whitespace-nowrap py-2.5">{shortDate(e.createdAt)}</td>
                      <td className="py-2.5">
                        <Badge tone={ACTION_TONE[e.action] ?? 'neutral'}>{e.action}</Badge>
                      </td>
                      <td className="py-2.5">
                        <Badge tone={SEV_TONE[e.severity] ?? 'neutral'} dot={false}>
                          {e.severity}
                        </Badge>
                      </td>
                      <td className="py-2.5 text-ink">
                        {e.categories.map((c) => c.category).join(', ')}
                      </td>
                      <td className="py-2.5">{e.provider}</td>
                      <td className="py-2.5 font-mono text-xs text-ink-3">
                        {e.correlationId.slice(0, 14)}…
                      </td>
                    </ExpandableRow>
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
    onError: (e) => alert(`Couldn't reset: ${errorMessage(e)}`),
  });
  return (
    <Card className="mb-4">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-sm font-semibold text-ink">Adaptive redact thresholds</h3>
        <Badge tone="info" dot={false}>
          learning
        </Badge>
      </div>
      <p className="mb-3 text-xs text-ink-3">
        Learned per category from your ✅ / ❌ labels below. A ❌ false-positive raises the bar
        (redact less); a barely-caught ✅ lowers it (stay sensitive). High-risk categories are
        capped so they can never be tuned to ignore a real secret.
      </p>
      {items.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface-raised px-3 py-2 text-xs text-ink-3">
          No feedback yet — label events below to tune thresholds. Until then the static default
          applies.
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
                aria-label={`Reset the ${t.category} threshold to default`}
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

const NOTE_CLASS: Record<FeedbackNote['tone'], string> = {
  ok: 'text-emerald-400',
  muted: 'text-ink-3',
  error: 'text-serious',
};

function SecurityDetail({
  event: e,
  adaptive,
  note,
  pending,
  onFeedback,
}: {
  event: SecurityEventItem;
  adaptive: boolean;
  note?: FeedbackNote;
  pending: boolean;
  onFeedback: (label: Label) => void;
}) {
  const canRate = adaptive && e.fusedScore != null && !!e.topCategory;
  // A failed label can be retried; a recorded (or already-recorded) one can't.
  const settled = note && note.tone !== 'error';
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {e.categories.map((c) => (
          <Badge
            key={c.category}
            tone={c.category === 'prompt_injection' ? 'critical' : 'warning'}
            dot={false}
          >
            {c.category}
            {c.count > 1 ? ` ×${c.count}` : ''}
          </Badge>
        ))}
        <span className="ml-auto font-mono text-[11px] text-ink-3">{e.correlationId}</span>
      </div>

      <div className="mb-1.5 text-[10px] uppercase tracking-wide text-ink-3">
        Offending prompt (secrets & PII masked)
      </div>
      {e.sample ? (
        <pre
          className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-3 text-[13px] leading-relaxed text-ink"
          style={{ borderColor: 'rgba(208,59,59,0.3)', background: 'rgba(208,59,59,0.05)' }}
        >
          {e.sample}
        </pre>
      ) : (
        <div className="rounded-lg border border-line bg-surface-raised px-3 py-2 text-xs text-ink-3">
          Sample not captured. Ensure{' '}
          <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">
            SECURITY_STORE_SAMPLE=true
          </code>{' '}
          on the gateway.
        </div>
      )}

      {canRate && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <span className="text-[11px] text-ink-3">
            Was this correct? Tunes <span className="font-medium text-ink-2">{e.topCategory}</span>{' '}
            (risk {e.fusedScore!.toFixed(2)}).
          </span>
          {!settled && (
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
          {note && (
            <span
              role={note.tone === 'error' ? 'alert' : 'status'}
              className={`text-[11px] ${NOTE_CLASS[note.tone]}`}
            >
              {note.text}
            </span>
          )}
        </div>
      )}

      <div className="mt-2 text-[11px] text-ink-3">{new Date(e.createdAt).toLocaleString()}</div>
    </div>
  );
}
