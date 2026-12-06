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
