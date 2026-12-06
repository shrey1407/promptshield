import { Fragment, type KeyboardEvent, type ReactNode } from 'react';
import { ACCENT } from '../lib/chart-theme';
import { Sparkline } from '../lib/charts';
import { errorMessage } from '../lib/api';
import type { RequestStatus } from '../lib/types';

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[26px] font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Card({
  title,
  action,
  children,
  className = '',
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card p-5 ${className}`}>
      {(title || action) && (
        <div className="mb-4 flex items-center justify-between">
          {title && <h2 className="text-sm font-medium text-ink-2">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Kpi({
  label,
  value,
  sub,
  accent = ACCENT,
  spark,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
  spark?: number[];
}) {
  return (
    <div className="card group relative overflow-hidden p-5 animate-fade-up">
      <div
        className="absolute inset-x-0 top-0 h-px opacity-60"
        style={{ background: `linear-gradient(90deg, transparent, ${accent}, transparent)` }}
      />
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wider text-ink-3">{label}</span>
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: accent }} />
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <span className="tnum text-[27px] font-semibold leading-none text-ink">{value}</span>
        {spark && spark.length > 1 && (
          <span className="opacity-80 transition group-hover:opacity-100">
            <Sparkline data={spark} color={accent} />
          </span>
        )}
      </div>
      {sub && <div className="mt-2 text-xs text-ink-2">{sub}</div>}
    </div>
  );
}

export function StateBlock({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'error' }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={`py-12 text-center text-sm ${tone === 'error' ? 'text-serious' : 'text-ink-3'}`}
    >
      {label}
    </div>
  );
}

interface QueryLike {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
}

/**
 * What a data card shows besides its content: the query's error (even over stale data, so a
 * gateway outage is never mistaken for "no data"), else a loading or empty line while there's
 * nothing to render. Renders nothing once data is available.
 */
export function QueryState({
  query,
  isEmpty,
  empty,
}: {
  query: QueryLike;
  isEmpty: boolean;
  empty: string;
}) {
  if (query.isError)
    return <StateBlock tone="error" label={`Couldn't load: ${errorMessage(query.error)}`} />;
  if (!isEmpty) return null;
  return <StateBlock label={query.isLoading ? 'Loading…' : empty} />;
}

/**
 * A table row that expands a detail row beneath it. Clickable, and reachable by keyboard: Tab to
 * focus, Enter/Space to toggle, with aria-expanded announcing the state.
 */
export function ExpandableRow({
  open,
  onToggle,
  colSpan,
  detail,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  colSpan: number;
  detail: ReactNode;
  children: ReactNode;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault(); // Space would scroll the page
    onToggle();
  };
  return (
    <Fragment>
      <tr
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={onKeyDown}
        className="cursor-pointer border-t border-line transition hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent/60"
      >
        {children}
      </tr>
      {open && (
        <tr className="border-t border-line bg-surface-raised/40">
          <td colSpan={colSpan} className="px-1 py-3">
            {detail}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export type Tone = 'good' | 'warning' | 'serious' | 'critical' | 'info' | 'neutral';

const TONE: Record<Tone, { bg: string; fg: string }> = {
  good: { bg: 'rgba(12,163,12,0.14)', fg: '#4ade80' },
  warning: { bg: 'rgba(250,178,25,0.14)', fg: '#fab219' },
  serious: { bg: 'rgba(236,131,90,0.14)', fg: '#ec835a' },
  critical: { bg: 'rgba(208,59,59,0.16)', fg: '#f26d6d' },
  info: { bg: 'rgba(57,135,229,0.14)', fg: '#5aa2f0' },
  neutral: { bg: 'rgba(255,255,255,0.06)', fg: '#9c9ca8' },
};

export function Badge({
  tone,
  children,
  dot = true,
  title,
}: {
  tone: Tone;
  children: ReactNode;
  dot?: boolean;
  title?: string;
}) {
  const c = TONE[tone];
  return (
    <span className="pill" style={{ background: c.bg, color: c.fg }} title={title}>
      {dot && <span className="h-1.5 w-1.5 rounded-full" style={{ background: c.fg }} />}
      {children}
    </span>
  );
}

// `satisfies` keeps this exhaustive: a new RequestStatus without a tone fails to compile.
const REQUEST_TONE: Record<string, Tone> = {
  success: 'good',
  cached: 'info',
  error: 'critical',
  rate_limited: 'warning',
  blocked: 'critical',
  cancelled: 'warning', // client disconnected mid-stream: notable, not a failure
} satisfies Record<RequestStatus, Tone>;
const HEALTH_TONE: Record<string, Tone> = {
  healthy: 'good',
  degraded: 'warning',
  down: 'critical',
  unknown: 'neutral',
  unconfigured: 'neutral',
};
const HEALTH_LABEL: Record<string, string> = { unconfigured: 'not configured' };

export function StatusBadge({
  status,
  kind = 'request',
}: {
  status: string;
  kind?: 'request' | 'health';
}) {
  const tone = (kind === 'health' ? HEALTH_TONE : REQUEST_TONE)[status] ?? 'neutral';
  const label = kind === 'health' ? (HEALTH_LABEL[status] ?? status) : status;
  return <Badge tone={tone}>{label}</Badge>;
}
