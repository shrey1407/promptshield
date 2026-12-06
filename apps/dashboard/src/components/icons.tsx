import { useId, type SVGProps } from 'react';

const PATHS: Record<string, string> = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
  usage: 'M3 12h3l3 8 4-16 3 8h5',
  cost: 'M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  health: 'M20.8 7.6a5.5 5.5 0 0 0-9.8-1.6A5.5 5.5 0 0 0 3.2 12l1.3 0 2-3 3 6 2-4 1.5 2h5.3',
  security: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z',
  budgets: 'M3 7h15a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H5a2 2 0 0 1-2-2zM16 12h2M3 7V6a2 2 0 0 1 2-2h11',
  alerts: 'M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  labs: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3M7.5 15h9',
  logs: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  settings: 'M4 6h11M4 12h4M4 18h9M18 4v4M9 10v4M15 16v4',
  start:
    'M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2a2.6 2.6 0 0 0-3-3zM12 15l-3-3a13 13 0 0 1 8-9c2.5 0 4 1.5 4 4a13 13 0 0 1-9 8zM15 9h.01',
  playground:
    'M8 9l3 3-3 3M13 15h3M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
  models: 'M12 2l8 4.5v9L12 20l-8-4.5v-9zM12 2v18M4 6.5l8 4.5 8-4.5',
  compare: 'M5 20V11M12 20V4M19 20V8M3 20h18',
  keys: 'M15 7a4 4 0 1 1-3.9 5H8v3H5v3H2v-3.5L9.1 10A4 4 0 0 1 15 7zM16.5 8.5h.01',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
};

export function Icon({ name, ...props }: { name: string } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      width={18}
      height={18}
      {...props}
    >
      <path d={PATHS[name] ?? PATHS.overview} />
    </svg>
  );
}

/** Brand shield mark with a subtle gradient. */
export function ShieldMark({ className = '' }: { className?: string }) {
  // Per-instance gradient id: the mark can render more than once (sidebar + mobile top bar).
  const id = `shield${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 24 24" width={26} height={26} className={className} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3987e5" />
          <stop offset="100%" stopColor="#9085e9" />
        </linearGradient>
      </defs>
      <path
        d="M12 2.5l7.5 3.2v5.1c0 4.9-3.2 8.6-7.5 10.7-4.3-2.1-7.5-5.8-7.5-10.7V5.7z"
        fill={`url(#${id})`}
        opacity="0.18"
      />
      <path
        d="M12 2.5l7.5 3.2v5.1c0 4.9-3.2 8.6-7.5 10.7-4.3-2.1-7.5-5.8-7.5-10.7V5.7z"
        fill="none"
        stroke={`url(#${id})`}
        strokeWidth="1.6"
      />
      <path
        d="M8.5 12.2l2.4 2.4 4.6-5"
        fill="none"
        stroke={`url(#${id})`}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
