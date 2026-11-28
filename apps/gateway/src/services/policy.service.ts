/**
 * Effective-policy resolution: config defaults <- org overlay <- project overlay.
 * Cached briefly in the CacheStore (invalidation on policy change is Phase 3+). Drives
 * rate limiting and caching. See docs/15-development-plan.md (P1.7).
 */
import {
  type AuthPrincipal,
  type CacheStore,
  type EffectivePolicy,
  type Policy,
  type PolicyRepository,
} from '@promptshield/core';

export interface PolicyDefaults {
  requestsPerMin: number;
  cacheEnabled: boolean;
  cacheTtlSeconds: number;
  cacheScope: EffectivePolicy['cache']['scope'];
  cacheSemantic: boolean;
  cacheSemanticThreshold: number;
  securityEnabled: boolean;
  securityOnViolation: EffectivePolicy['security']['onViolation'];
  securityScanResponses: boolean;
  securityDetectors: string[];
  securityInjectionLlm: boolean;
  securityPiiNer: boolean;
  securitySecretsScanner: boolean;
  securityFusion: boolean;
}

const RESOLVE_CACHE_TTL_SECONDS = 30;

export class PolicyService {
  constructor(
    private readonly repo: PolicyRepository,
    private readonly cache: CacheStore,
    private readonly defaults: PolicyDefaults,
  ) {}

  async resolve(principal: AuthPrincipal): Promise<EffectivePolicy> {
    const cacheKey = `policy:${principal.organizationId}:${principal.projectId}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) return JSON.parse(cached) as EffectivePolicy;

    let effective: EffectivePolicy = {
      rateLimit: { requestsPerMin: this.defaults.requestsPerMin },
      cache: {
        enabled: this.defaults.cacheEnabled,
        ttlSeconds: this.defaults.cacheTtlSeconds,
        scope: this.defaults.cacheScope,
        semantic: this.defaults.cacheSemantic,
        semanticThreshold: this.defaults.cacheSemanticThreshold,
      },
      security: {
        enabled: this.defaults.securityEnabled,
        onViolation: this.defaults.securityOnViolation,
        detectors: this.defaults.securityDetectors,
        scanResponses: this.defaults.securityScanResponses,
        injectionLlm: this.defaults.securityInjectionLlm,
        piiNer: this.defaults.securityPiiNer,
        secretsScanner: this.defaults.securitySecretsScanner,
        fusion: this.defaults.securityFusion,
      },
    };

    const overlays = await this.repo.findForScope(principal.organizationId, principal.projectId);
    // Org-level (projectId null) first, then project-level, so project wins.
    const ordered = [
      ...overlays.filter((p) => p.projectId == null),
      ...overlays.filter((p) => p.projectId === principal.projectId),
    ];
    for (const overlay of ordered) effective = apply(effective, overlay);

    await this.cache.set(cacheKey, JSON.stringify(effective), RESOLVE_CACHE_TTL_SECONDS);
    return effective;
  }
}

function apply(base: EffectivePolicy, overlay: Policy): EffectivePolicy {
  return {
    rateLimit: {
      requestsPerMin: overlay.rateLimit?.requestsPerMin ?? base.rateLimit.requestsPerMin,
    },
    cache: {
      enabled: overlay.cache?.enabled ?? base.cache.enabled,
      ttlSeconds: overlay.cache?.ttlSeconds ?? base.cache.ttlSeconds,
      scope: overlay.cache?.scope ?? base.cache.scope,
      semantic: overlay.cache?.semantic ?? base.cache.semantic,
      semanticThreshold: overlay.cache?.semanticThreshold ?? base.cache.semanticThreshold,
    },
    security: {
      enabled: overlay.security?.enabled ?? base.security.enabled,
      onViolation: overlay.security?.onViolation ?? base.security.onViolation,
      detectors: overlay.security?.detectors ?? base.security.detectors,
      scanResponses: overlay.security?.scanResponses ?? base.security.scanResponses,
      injectionLlm: overlay.security?.injectionLlm ?? base.security.injectionLlm,
      piiNer: overlay.security?.piiNer ?? base.security.piiNer,
      secretsScanner: overlay.security?.secretsScanner ?? base.security.secretsScanner,
      fusion: overlay.security?.fusion ?? base.security.fusion,
    },
  };
}
