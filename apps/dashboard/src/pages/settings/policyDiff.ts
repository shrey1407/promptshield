import type { PolicyPatch } from '../../lib/api';
import type { EffectivePolicy } from '../../lib/types';

/** The listed fields of `draft` that differ from `base`, or undefined when none do. */
function changedFields<T, K extends keyof T>(
  base: T,
  draft: T,
  keys: readonly K[],
): Partial<Pick<T, K>> | undefined {
  const diff: Partial<Pick<T, K>> = {};
  for (const key of keys) {
    if (base[key] !== draft[key]) diff[key] = draft[key];
  }
  return Object.keys(diff).length > 0 ? diff : undefined;
}

/**
 * The PUT /api/settings/policy body for an edited policy: only the fields that differ from what
 * the gateway returned. Sending the whole effective policy would pin every env default into the
 * org overlay, so later .env changes would silently stop applying.
 */
export function diffPolicy(base: EffectivePolicy, draft: EffectivePolicy): PolicyPatch {
  const patch: PolicyPatch = {};
  const rateLimit = changedFields(base.rateLimit, draft.rateLimit, ['requestsPerMin']);
  const cache = changedFields(base.cache, draft.cache, [
    'enabled',
    'ttlSeconds',
    'scope',
    'semantic',
  ]);
  const security = changedFields(base.security, draft.security, [
    'enabled',
    'onViolation',
    'scanResponses',
    'injectionLlm',
    'piiNer',
    'secretsScanner',
    'fusion',
  ]);
  if (rateLimit) patch.rateLimit = rateLimit;
  if (cache) patch.cache = cache;
  if (security) patch.security = security;
  return patch;
}

export function isEmptyPatch(patch: PolicyPatch): boolean {
  return Object.keys(patch).length === 0;
}
