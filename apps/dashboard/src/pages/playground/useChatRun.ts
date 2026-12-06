import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, chatStream, errorMessage, isAbortError, type ChatRequestBody } from '../../lib/api';
import type { ChatResponse } from '../../lib/types';

/**
 * One request's outcome, together with the options it was sent with — so toggling Stream or
 * Optimize afterwards can't change (or hide) how an earlier result renders.
 */
export interface RunOutput {
  mode: 'json' | 'stream';
  optimized: boolean;
  provider: string;
  model: string;
  content: string;
  /** Null until a stream's terminal chunk arrives (and stays null if it's stopped first). */
  usage: ChatResponse['usage'] | null;
  finishReason: string | null;
  /** The user pressed Stop mid-stream; `content` holds what arrived before that. */
  stopped: boolean;
  /** The full JSON response — non-streaming requests only. */
  response: ChatResponse | null;
}

/** Sends Playground requests (JSON or SSE) and tracks the in-flight one so it can be stopped. */
export function useChatRun() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<RunOutput | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Leaving the page cancels the in-flight request instead of letting it run on unobserved.
  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(
    async (body: ChatRequestBody, opts: { stream: boolean; optimize: boolean }) => {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setBusy(true);
      setError(null);
      const sent = {
        optimized: opts.optimize,
        provider: body.provider ?? '',
        model: body.model,
        stopped: false,
      };
      try {
        if (opts.stream) {
          setOutput({
            ...sent,
            mode: 'stream',
            content: '',
            usage: null,
            finishReason: null,
            response: null,
          });
          const final = await chatStream(
            body,
            (delta) => setOutput((o) => o && { ...o, content: o.content + delta }),
            ctrl.signal,
          );
          setOutput(
            (o) =>
              o && {
                ...o,
                // The terminal chunk says whether the counts were reported by the provider or estimated.
                usage: final.usage
                  ? { ...final.usage, estimated: final.usage.estimated ?? false }
                  : null,
                finishReason: final.finish_reason ?? null,
              },
          );
        } else {
          setOutput(null);
          const res = await api.chat(body, ctrl.signal);
          setOutput({
            ...sent,
            mode: 'json',
            provider: res.provider,
            model: res.model,
            content: res.message.content,
            usage: res.usage,
            finishReason: res.finish_reason,
            response: res,
          });
        }
      } catch (e) {
        // Stop (or leaving the page) aborts the fetch: keep what streamed so far — it isn't a gateway error.
        if (isAbortError(e)) setOutput((o) => o && { ...o, stopped: true });
        else setError(errorMessage(e));
      } finally {
        // Every outcome can land in the request log (a stopped stream is recorded as `cancelled` with
        // its partial usage), so refresh analytics/logs either way; the aggregator lags a beat.
        for (const key of ['overview', 'usage', 'logs'])
          void qc.invalidateQueries({ queryKey: [key] });
        if (abortRef.current === ctrl) {
          abortRef.current = null;
          setBusy(false);
        }
      }
    },
    [qc],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  return { busy, error, output, send, stop };
}
