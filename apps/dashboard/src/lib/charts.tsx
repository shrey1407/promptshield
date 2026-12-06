import { useId } from 'react';
import { ACCENT } from './chart-theme';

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
      <polyline
        points={pts.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
