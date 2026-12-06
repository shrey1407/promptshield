import type { MetaInfo } from '../../lib/types';
import { Card } from '../../components/ui';

const envOf = (name: string) => `${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;

export function ProvidersCard({ meta }: { meta: MetaInfo }) {
  const configured = meta.providers.filter((p) => p.configured);
  const missing = meta.providers.filter((p) => !p.configured);
  return (
    <Card title={`Providers · ${configured.length}/${meta.providers.length} configured`}>
      <div className="flex flex-wrap gap-2">
        {configured.map((p) => (
          <span
            key={p.name}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"
            style={{
              borderColor: 'rgba(12,163,12,0.35)',
              background: 'rgba(12,163,12,0.08)',
              color: '#4ade80',
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-good" />
            {p.name}
            {p.local && <span className="text-[10px] uppercase text-ink-3">local</span>}
          </span>
        ))}
      </div>
      {missing.length > 0 && (
        <>
          <div className="mb-2 mt-4 text-xs text-ink-3">
            Set a key in <code className="rounded bg-surface-hover px-1 py-0.5 text-ink">.env</code>{' '}
            to enable:
          </div>
          <div className="flex flex-wrap gap-2">
            {missing.map((p) => (
              <span
                key={p.name}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-raised px-3 py-1.5 text-sm text-ink-3"
              >
                {p.name}
                <span className="font-mono text-[10px] text-ink-3/70">{envOf(p.name)}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
