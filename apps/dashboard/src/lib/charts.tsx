import { useId } from 'react';

/**
 * Shared chart theme. Series colors are the dataviz reference *dark* categorical palette in
 * fixed order (never cycled); magnitude charts use a single hue; status colors stay reserved.
 */
export const SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9'] as const;

// Theme tokens hold bare RGB channels (see index.css), so raw style values wrap them in rgb().
export const AXIS = 'rgb(var(--axis))';
export const GRID = 'rgb(var(--grid))';
export const INK = 'rgb(var(--ink))';
export const INK_2 = 'rgb(var(--ink-2))';
export const ACCENT = 'rgb(var(--accent))';
export const BORDER_STRONG = 'var(--border-strong)'; // already a translucent color

export const axisProps = {
  stroke: AXIS,
  tick: { fill: AXIS, fontSize: 11 },
  tickLine: false,
  axisLine: false,
} as const;

export const tooltipStyle = {
  background: 'rgba(20,20,24,0.96)',
  border: `1px solid ${BORDER_STRONG}`,
  borderRadius: 12,
  boxShadow: '0 12px 32px -14px rgba(0,0,0,0.85)',
  fontSize: 12,
  padding: '8px 12px',
} as const;

export const tooltipLabelStyle = { color: INK, fontWeight: 600, marginBottom: 2 } as const;
export const tooltipItemStyle = { color: INK_2 } as const;
export const cursorFill = { fill: 'rgba(255,255,255,0.04)' } as const;

/** Tiny inline sparkline for KPI tiles. */
export function Sparkline({
  data,
  color = ACCENT,
  width = 96,
  height = 30,
}: {
  data: number[];
  color?: string;
  width?: number;
  height?: number;
}) {
  // Unique per instance: several sparklines share a page, and a duplicate gradient id makes every
  // one of them paint with whichever <linearGradient> the browser finds first.
  const gradientId = `spark${useId().replace(/:/g, '')}`;
  if (data.length < 2) return null;
  const max = Math.max(...data);
  const min = Math.min(...data);
  const span = max - min || 1;
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * (width - 2) + 1;
    const y = height - 2 - ((v - min) / span) * (height - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg width={width} height={height} className="overflow-visible" aria-hidden>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.35} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <polyline
        points={`1,${height - 1} ${pts.join(' ')} ${width - 1},${height - 1}`}
        fill={`url(#${gradientId})`}
        stroke="none"
      />
      <polyline points={pts.join(' ')} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
