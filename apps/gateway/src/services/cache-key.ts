/**
 * Deterministic cache-key derivation. Only deterministic requests are cacheable
 * (temperature 0/unset, non-streaming) so we never serve a stale sample for a
 * high-temperature prompt. Key is scoped per policy (global/org/project) so tenants never
 * collide unless explicitly sharing. See docs/16-edge-cases.md#cache.
 */
import { createHash } from 'node:crypto';
import type { AuthPrincipal, CacheScope, NormalizedChatRequest } from '@promptshield/core';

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

export function cacheKey(
  scope: CacheScope,
  principal: AuthPrincipal,
  req: NormalizedChatRequest,
): string {
  const canonical = JSON.stringify({
    p: req.provider,
    m: req.model,
    msgs: req.messages.map((x) => ({ r: x.role, c: x.content, n: x.name ?? null })),
    params: {
      temperature: req.params?.temperature ?? null,
      maxTokens: req.params?.maxTokens ?? null,
      topP: req.params?.topP ?? null,
      stop: req.params?.stop ?? null,
    },
  });
  const hash = createHash('sha256').update(canonical).digest('hex');
  return `cache:chat:${scope}:${scopeId(scope, principal)}:${hash}`;
}
