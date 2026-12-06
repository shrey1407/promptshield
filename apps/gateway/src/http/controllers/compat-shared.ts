/**
 * Shared helpers for the chat surfaces (/v1/chat, /v1/chat/completions, /v1/messages): provider
 * resolution, chat authorization, and opening an SSE stream. Keeps the controllers thin and
 * identical where they overlap.
 */
import type { Response } from 'express';
import {
  type AuthPrincipal,
  type NormalizedChunk,
  type ProviderRegistry,
  type RequestContext,
  ForbiddenError,
} from '@promptshield/core';
import type { ChatService } from '../../services/chat.service';

/**
 * OpenAI/Anthropic clients send only `model`. Resolve the PromptShield provider in priority order:
 *   1. an explicit `provider` field (extension),
 *   2. an `X-PromptShield-Provider` header,
 *   3. a `provider/model` slug — ONLY when the first segment is a registered provider (so real model
 *      names that contain '/', e.g. "meta-llama/llama-3.1-8b", stay intact),
 *   4. the gateway default provider.
 */
export function resolveTarget(
  model: string,
  providerField: string | undefined,
  headerProvider: string | undefined,
  registry: ProviderRegistry,
  defaultProvider: string,
): { provider: string; model: string } {
  if (providerField) return { provider: providerField, model };
  if (headerProvider) return { provider: headerProvider, model };
  const slash = model.indexOf('/');
  if (slash > 0) {
    const maybe = model.slice(0, slash);
    if (registry.has(maybe)) return { provider: maybe, model: model.slice(slash + 1) };
  }
  return { provider: defaultProvider, model };
}

/** Header value → trimmed non-empty string or undefined. */
export const headerProvider = (raw: string | undefined): string | undefined =>
  (raw || undefined)?.trim() || undefined;

/**
 * The key must carry the 'chat' scope. Its provider allowlist is enforced inside ChatService, on
 * every routing candidate (a primary-provider check here would miss routing/workflow targets).
 */
export function authorizeChat(principal: AuthPrincipal): void {
  if (!principal.scopes.includes('chat')) throw new ForbiddenError("api key lacks 'chat' scope");
}

/** Flatten a content field that may be a string or an array of `{type:'text', text}` blocks. */
export function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) =>
        p && typeof p === 'object' && (p as { type?: string }).type === 'text'
          ? ((p as { text?: string }).text ?? '')
          : '',
      )
      .join('');
  }
  return '';
}

/**
 * Start a ChatService stream for an HTTP response, BEFORE any header is written:
 *  • a client disconnect aborts the upstream call. It's detected on `res`: `req` 'close' fires as
 *    soon as the request body has been consumed (Node ≥16), not on disconnect — a listener there
 *    aborts every stream a few ms in and never sees the client actually leave;
 *  • the first chunk is pulled up front, so whatever fails before the first token (403 allowlist,
 *    422 security block, 402 budget, provider/routing errors) rejects here and the caller's normal
 *    error handler answers with the real status instead of a 200 stream carrying an error event.
 * Returns the full stream (first chunk included) for the caller to write out.
 */
export async function openChatStream(
  chat: ChatService,
  ctx: RequestContext,
  res: Response,
): Promise<AsyncIterable<NormalizedChunk>> {
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abort.abort();
  });
  const stream = chat.handleStream(ctx, abort.signal);
  const first = await stream.next();
  return resume(first, stream);
}

/** Replay an already-pulled first result, then the rest; closing early closes the source too. */
async function* resume<T>(first: IteratorResult<T>, rest: AsyncGenerator<T>): AsyncGenerator<T> {
  try {
    for (let r = first; !r.done; r = await rest.next()) yield r.value;
  } finally {
    await rest.return(undefined);
  }
}

/** Commit the response to Server-Sent Events. */
export function startSse(res: Response): void {
  res.status(200);
  res.setHeader('content-type', 'text/event-stream');
  res.setHeader('cache-control', 'no-cache, no-transform'); // no-transform also keeps compression off
  res.setHeader('connection', 'keep-alive');
  res.setHeader('x-accel-buffering', 'no'); // don't let proxies buffer SSE
  res.flushHeaders?.();
}
