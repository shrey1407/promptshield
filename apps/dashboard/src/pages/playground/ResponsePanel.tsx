import { Badge, Card, StateBlock } from '../../components/ui';
import { ms, requestCost } from '../../lib/format';
import type { RunOutput } from './useChatRun';

/** The model's reply plus what the gateway added: cache, cost, latency, routing, tokens. */
export function ResponsePanel({
  busy,
  error,
  output,
}: {
  busy: boolean;
  error: string | null;
  output: RunOutput | null;
}) {
  const streaming = busy && output?.mode === 'stream';
  return (
    <Card title="Response">
      {error && <GatewayError message={error} />}

      {!error && !output && !busy && (
        <StateBlock label="Send a request to see the model response and what the gateway added." />
      )}

      {(output || busy) && (
        <div className="space-y-4">
          <div className="whitespace-pre-wrap rounded-lg border border-line bg-surface-raised p-4 text-sm leading-relaxed text-ink">
            {output?.content || <span className="text-ink-3">…</span>}
            {streaming && (
              <span
                className="ml-0.5 inline-block h-4 w-1.5 animate-pulse-soft bg-accent align-middle"
                aria-hidden
              />
            )}
          </div>
          {output && !busy && <Inspector output={output} />}
        </div>
      )}
    </Card>
  );
}

function GatewayError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="mb-3 rounded-lg border p-3 text-sm"
      style={{
        borderColor: 'rgba(208,59,59,0.4)',
        background: 'rgba(208,59,59,0.08)',
        color: '#f26d6d',
      }}
    >
      <div className="font-medium">Gateway rejected or failed the request</div>
      <div className="mt-1 text-xs text-ink-2">{message}</div>
      <div className="mt-2 text-[11px] text-ink-3">
        This is the gateway doing its job — e.g. a blocked prompt-injection, missing provider key,
        rate limit, or budget cap.
      </div>
    </div>
  );
}

function Inspector({ output: o }: { output: RunOutput }) {
  const r = o.response; // JSON responses carry cache/cost/latency; streams don't
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {r ? (
          <Badge tone={r.cache.hit ? 'info' : 'neutral'}>
            {r.cache.hit ? 'Cache HIT' : 'Fresh'}
          </Badge>
        ) : (
          <Badge tone="neutral">Streamed</Badge>
        )}
        <Badge tone="neutral" dot={false}>
          {o.provider} · {o.model}
        </Badge>
        {r && (
          <Badge tone="good" dot={false}>
            {ms(r.latency_ms)}
          </Badge>
        )}
        {r && (
          <Badge tone="good" dot={false}>
            {requestCost(r.cost.amount, r.cost.currency)}
          </Badge>
        )}
        {r?.ab_variant && (
          <Badge tone="info" dot={false}>
            A/B: {r.ab_variant}
          </Badge>
        )}
        {o.optimized && (
          <Badge tone="info" dot={false}>
            optimized
          </Badge>
        )}
        {o.stopped && (
          <Badge tone="warning" dot={false}>
            stopped
          </Badge>
        )}
        {o.finishReason && o.finishReason !== 'stop' && (
          <Badge
            tone="warning"
            dot={false}
            title="The provider's finish reason (e.g. length = hit max tokens)"
          >
            finish: {o.finishReason}
          </Badge>
        )}
      </div>

      <TokenTiles usage={o.usage} stopped={o.stopped} />

      {r && (
        <details className="text-xs">
          <summary className="cursor-pointer text-ink-3 hover:text-ink-2">Raw JSON</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-lg border border-line bg-surface-raised p-3 text-[11px] text-ink-2">
            {JSON.stringify(r, null, 2)}
          </pre>
        </details>
      )}
    </>
  );
}

function TokenTiles({ usage, stopped }: { usage: RunOutput['usage']; stopped: boolean }) {
  const tiles = [
    { label: 'Prompt', value: usage?.prompt_tokens },
    { label: 'Completion', value: usage?.completion_tokens },
    { label: 'Total', value: usage?.total_tokens },
  ];
  return (
    <div>
      <div className="grid grid-cols-3 gap-2 text-center">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border border-line bg-surface-raised py-2.5">
            <div className="tnum text-lg font-semibold text-ink">
              {t.value != null ? t.value.toLocaleString() : '—'}
            </div>
            <div className="text-[10px] uppercase tracking-wide text-ink-3">
              {t.label} tok{usage?.estimated ? ' *' : ''}
            </div>
          </div>
        ))}
      </div>
      {usage?.estimated && (
        <p className="mt-1.5 text-[11px] text-ink-3">
          * Estimated by the gateway — the provider didn't report usage.
        </p>
      )}
      {!usage && (
        <p className="mt-1.5 text-[11px] text-ink-3">
          {stopped
            ? 'Stopped before the usage report arrived.'
            : 'The stream ended without a usage report.'}
        </p>
      )}
    </div>
  );
}
