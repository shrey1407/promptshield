import type { ReactNode } from 'react';
import { Sparkline } from '../lib/charts';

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
  accent = 'var(--accent)',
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
    <div className={`py-12 text-center text-sm ${tone === 'error' ? 'text-serious' : 'text-ink-3'}`}>
      {label}
    </div>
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

export function Badge({ tone, children, dot = true }: { tone: Tone; children: ReactNode; dot?: boolean }) {
  const c = TONE[tone];
  return (
    <span className="pill" style={{ background: c.bg, color: c.fg }}>
      {dot && <span className="h-1.5 w-1.5 rounded-full" style={{ background: c.fg }} />}
      {children}
    </span>
  );
}

const REQUEST_TONE: Record<string, Tone> = {
  success: 'good',
  cached: 'info',
  error: 'critical',
  rate_limited: 'warning',
  blocked: 'critical',
};
const HEALTH_TONE: Record<string, Tone> = {
  healthy: 'good',
  degraded: 'warning',
  down: 'critical',
  unknown: 'neutral',
};

export function StatusBadge({ status, kind = 'request' }: { status: string; kind?: 'request' | 'health' }) {
  const map = kind === 'health' ? HEALTH_TONE : REQUEST_TONE;
  return <Badge tone={map[status] ?? 'neutral'}>{status}</Badge>;
}
