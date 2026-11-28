/**
 * Shared helpers for the wire-compatible surfaces (/v1/chat/completions, /v1/messages): provider
 * resolution and chat authorization. Keeps the OpenAI + Anthropic controllers thin and identical
 * where they overlap.
 */
import { type AuthPrincipal, type ProviderRegistry, ForbiddenError } from '@promptshield/core';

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

export function authorizeChat(principal: AuthPrincipal, provider: string): void {
  if (!principal.scopes.includes('chat')) throw new ForbiddenError("api key lacks 'chat' scope");
  if (principal.allowedProviders && !principal.allowedProviders.includes(provider)) {
    throw new ForbiddenError(`api key is not allowed to use provider '${provider}'`);
  }
}

/** Flatten a content field that may be a string or an array of `{type:'text', text}` blocks. */
export function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === 'object' && (p as { type?: string }).type === 'text' ? (p as { text?: string }).text ?? '' : ''))
      .join('');
  }
  return '';
}
