import type { ChatRequestBody } from '../../lib/api';

export const STRATEGIES = ['explicit', 'cheapest', 'fastest', 'fallback', 'balanced'] as const;
export type Strategy = (typeof STRATEGIES)[number];

/** Everything the request composer edits. */
export interface ChatDraft {
  /** '' → the gateway's default provider. */
  provider: string;
  /** '' → the first model the provider lists. */
  model: string;
  /** Type a model id instead of picking from the discovered list. */
  customModel: boolean;
  system: string;
  prompt: string;
  temperature: number;
  /** '' → the gateway's default cap. */
  maxTokens: string;
  stream: boolean;
  optimize: boolean;
  strategy: Strategy;
}

export const INITIAL_DRAFT: ChatDraft = {
  provider: '',
  model: '',
  customModel: false,
  system: '',
  prompt: 'Explain what an AI gateway does in two sentences.',
  // Deterministic requests are cacheable, so "send it twice" shows a cache hit out of the box.
  temperature: 0,
  maxTokens: '',
  stream: false,
  optimize: false,
  strategy: 'explicit',
};

export function buildChatBody(draft: ChatDraft, provider: string, model: string): ChatRequestBody {
  const messages: ChatRequestBody['messages'] = [];
  if (draft.system.trim()) messages.push({ role: 'system', content: draft.system });
  messages.push({ role: 'user', content: draft.prompt });
  return {
    provider,
    model,
    messages,
    params: {
      temperature: draft.temperature,
      ...(draft.maxTokens ? { max_tokens: Number(draft.maxTokens) } : {}),
      ...(draft.optimize ? { optimize: true } : {}),
    },
    ...(draft.strategy !== 'explicit' ? { routing: { strategy: draft.strategy } } : {}),
  };
}

/** The cURL equivalent of a Playground request, sent to `origin` (the dashboard proxies to the gateway). */
export function buildCurl(body: ChatRequestBody, stream: boolean, origin: string): string {
  const payload = stream ? { ...body, params: { ...body.params, stream: true } } : body;
  // The JSON sits in a single-quoted shell string, which can't contain a quote: close the string,
  // emit an escaped quote, reopen it (' → '\'').
  const json = JSON.stringify(payload, null, 2).replace(/'/g, `'\\''`);
  return [
    // -N: print SSE events as they arrive instead of buffering them.
    `curl${stream ? ' -N' : ''} -X POST ${origin}/v1/chat`,
    `  -H "Authorization: Bearer $PROMPTSHIELD_KEY"`,
    `  -H "Content-Type: application/json"`,
    `  -d '${json}'`,
  ].join(' \\\n');
}
