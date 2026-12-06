import { useId, useMemo, useState, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type ChatRequestBody } from '../../lib/api';
import type { MetaInfo } from '../../lib/types';
import { Card } from '../../components/ui';
import { STRATEGIES, buildChatBody, buildCurl, type ChatDraft, type Strategy } from './request';

/** A provider's live model list (OpenRouter's ~300, say), with the catalog as fallback; cached per provider. */
function useProviderModels(provider: string) {
  const live = useQuery({
    queryKey: ['models-live', provider],
    queryFn: () => api.modelsLive(provider),
    staleTime: 5 * 60_000,
    enabled: !!provider,
  });
  const models = useMemo(() => (live.data?.models ?? []).map((m) => m.id), [live.data]);
  return { models, source: live.data?.source, loading: live.isLoading };
}

export function RequestComposer({
  meta,
  draft,
  onChange,
  promptRef,
  busy,
  canStop,
  onSend,
  onStop,
}: {
  meta?: MetaInfo;
  draft: ChatDraft;
  onChange: (patch: Partial<ChatDraft>) => void;
  promptRef: RefObject<HTMLTextAreaElement>;
  busy: boolean;
  canStop: boolean;
  onSend: (body: ChatRequestBody) => void;
  onStop: () => void;
}) {
  const [showCurl, setShowCurl] = useState(false);
  // Empty until /api/meta names the gateway's default provider.
  const provider = draft.provider || meta?.defaultProvider || '';
  const { models, source, loading } = useProviderModels(provider);
  // With a model list and no custom id, default to the provider's first model.
  const model = draft.customModel ? draft.model : draft.model || models[0] || '';
  const body = useMemo(() => buildChatBody(draft, provider, model), [draft, provider, model]);
  const needsModel = !!provider && !loading && !model.trim();

  return (
    <Card title="Request">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-xs text-ink-3">Provider</span>
            <select
              value={provider}
              onChange={(e) =>
                onChange({ provider: e.target.value, model: '', customModel: false })
              }
              className="field w-full"
            >
              {meta ? (
                meta.providers.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                    {p.configured ? '' : ' (no key)'}
                  </option>
                ))
              ) : (
                <option value="">loading…</option>
              )}
            </select>
          </label>
          <ModelField
            models={models}
            source={source}
            loading={loading}
            model={model}
            customModel={draft.customModel}
            onChange={onChange}
          />
        </div>

        <label className="block">
          <span className="mb-1 block text-xs text-ink-3">System prompt (optional)</span>
          <textarea
            value={draft.system}
            onChange={(e) => onChange({ system: e.target.value })}
            rows={2}
            className="field w-full resize-y"
            placeholder="You are a helpful assistant."
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-xs text-ink-3">User message</span>
          <textarea
            ref={promptRef}
            value={draft.prompt}
            onChange={(e) => onChange({ prompt: e.target.value })}
            rows={4}
            className="field w-full resize-y"
          />
        </label>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs text-ink-3">Temperature</span>
            <input
              type="number"
              step="0.1"
              min="0"
              max="2"
              value={draft.temperature}
              onChange={(e) => onChange({ temperature: Number(e.target.value) })}
              className="field w-full"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-3">Max tokens</span>
            <input
              type="number"
              min="1"
              value={draft.maxTokens}
              onChange={(e) => onChange({ maxTokens: e.target.value })}
              placeholder="auto"
              className="field w-full"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-3">Routing</span>
            <select
              value={draft.strategy}
              onChange={(e) => onChange({ strategy: e.target.value as Strategy })}
              className="field w-full"
            >
              {STRATEGIES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-2">
            <input
              type="checkbox"
              checked={draft.stream}
              onChange={(e) => onChange({ stream: e.target.checked })}
            />{' '}
            Stream (SSE)
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-2">
            <input
              type="checkbox"
              checked={draft.optimize}
              onChange={(e) => onChange({ optimize: e.target.checked })}
            />{' '}
            Optimize prompt
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            onClick={() => onSend(body)}
            disabled={busy || !provider || !model.trim()}
            className="btn-primary disabled:opacity-50"
          >
            {busy ? 'Sending…' : 'Send request'}
          </button>
          {canStop && (
            <button onClick={onStop} className="btn">
              Stop
            </button>
          )}
          <button
            onClick={() => setShowCurl((v) => !v)}
            aria-expanded={showCurl}
            className="btn ml-auto"
          >
            {showCurl ? 'Hide' : 'Show'} cURL
          </button>
        </div>
        {needsModel && (
          <p className="text-xs text-ink-3">Enter a model id (e.g. deepseek-flash) to send.</p>
        )}

        {showCurl && (
          <pre className="max-h-64 overflow-auto rounded-lg border border-line bg-surface-raised p-3 text-[11px] leading-relaxed text-ink-2">
            {buildCurl(body, draft.stream, window.location.origin)}
          </pre>
        )}
      </div>
    </Card>
  );
}

/** Model picker: the provider's discovered models, or a free-text id ("custom id"). */
function ModelField({
  models,
  source,
  loading,
  model,
  customModel,
  onChange,
}: {
  models: string[];
  source?: 'live' | 'catalog';
  loading: boolean;
  /** The effective model: the typed or picked id, else the provider's first. */
  model: string;
  customModel: boolean;
  onChange: (patch: Partial<ChatDraft>) => void;
}) {
  const id = useId();
  const pickFromList = models.length > 0 && !customModel;
  return (
    <div>
      {/* The toggle sits outside the <label>: a button inside one becomes the labelled control. */}
      <div className="mb-1 flex items-center justify-between gap-2 text-xs text-ink-3">
        <span>
          <label htmlFor={id}>Model</label>
          {loading && <span className="ml-1.5 text-ink-3/70">loading…</span>}
          {!loading && models.length > 0 && (
            <span className="ml-1.5 text-ink-3/70">
              {models.length} · {source === 'live' ? 'live' : 'catalog'}
            </span>
          )}
        </span>
        {models.length > 0 && (
          <button
            type="button"
            onClick={() => onChange({ customModel: !customModel, model: '' })}
            className="text-[11px] text-accent hover:underline"
          >
            {customModel ? 'pick from list' : 'custom id'}
          </button>
        )}
      </div>
      {pickFromList ? (
        <select
          id={id}
          value={model}
          onChange={(e) => onChange({ model: e.target.value })}
          className="field w-full font-mono text-[13px]"
        >
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          value={model}
          onChange={(e) => onChange({ model: e.target.value })}
          placeholder={models[0] ?? 'model id'}
          className="field w-full font-mono text-[13px]"
        />
      )}
    </div>
  );
}
