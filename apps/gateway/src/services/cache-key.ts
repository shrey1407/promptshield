/**
 * Deterministic cache-key derivation. Only deterministic requests are cacheable
 * (temperature 0/unset, non-streaming) so we never serve a stale sample for a
 * high-temperature prompt. Key is scoped per policy (global/org/project) so tenants never
 * collide unless explicitly sharing. See docs/16-edge-cases.md §cache.
 */
import { createHash } from 'node:crypto';
import type {
  AuthPrincipal,
  CacheScope,
  ChatMessage,
  NormalizedChatRequest,
} from '@promptshield/core';

export function isCacheable(req: NormalizedChatRequest): boolean {
  const temp = req.params?.temperature;
  const deterministic = temp === undefined || temp === 0;
  const streaming = req.params?.stream === true;
  return deterministic && !streaming;
}

function scopeId(scope: CacheScope, principal: AuthPrincipal): string {
  switch (scope) {
    case 'global':
      return 'global';
    case 'org':
      return principal.organizationId;
    case 'project':
    default:
      return principal.projectId;
  }
}

const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

const canonicalMessage = (m: ChatMessage) => ({ r: m.role, c: m.content, n: m.name ?? null });

/**
 * Everything besides the messages that decides which model answers and how: the target, the
 * routing spec (candidates replace the target, and the strategy orders them), and the params.
 */
function answerShape(req: NormalizedChatRequest) {
  const candidates = req.routing?.candidates ?? [];
  return {
    p: req.provider,
    m: req.model,
    route:
      candidates.length > 0
        ? { s: req.routing?.strategy ?? null, c: candidates.map((c) => [c.provider, c.model]) }
        : null,
    params: {
      temperature: req.params?.temperature ?? null,
      maxTokens: req.params?.maxTokens ?? null,
      topP: req.params?.topP ?? null,
      stop: req.params?.stop ?? null,
    },
  };
}

export function cacheKey(
  scope: CacheScope,
  principal: AuthPrincipal,
  req: NormalizedChatRequest,
): string {
  const hash = digest({ ...answerShape(req), msgs: req.messages.map(canonicalMessage) });
  return `cache:chat:${scope}:${scopeId(scope, principal)}:${hash}`;
}

export interface SemanticKey {
  /** Exact-match partition: answer shape + system prompt + every turn except the last user one. */
  scope: string;
  /** The final user turn — the only text compared by similarity. */
  text: string;
}

/**
 * Semantic-cache key. Similarity only ever applies to the final user turn; the model, routing,
 * params, system prompt and earlier turns are hashed into the scope and must match exactly, so a
 * paraphrased question can hit but a different model, temperature or system prompt never does.
 * Returns null when there is no user turn to compare.
 */
export function semanticKey(
  scope: CacheScope,
  principal: AuthPrincipal,
  req: NormalizedChatRequest,
): SemanticKey | null {
  let last = -1;
  for (let i = req.messages.length - 1; i >= 0 && last < 0; i -= 1) {
    if (req.messages[i]!.role === 'user') last = i;
  }
  const text = last >= 0 ? req.messages[last]!.content : '';
  if (!text.trim()) return null;

  // Keep the user turn's position (as a placeholder) so the surrounding context stays exact.
  const context = req.messages.map((m, i) =>
    i === last ? { r: 'user', c: null } : canonicalMessage(m),
  );
  const hash = digest({ ...answerShape(req), context });
  return { scope: `cache:semantic:${scope}:${scopeId(scope, principal)}:${hash}`, text };
}
