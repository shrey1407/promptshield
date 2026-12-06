/**
 * SettingsService — runtime-editable gateway policy. Reads the caller's *effective* policy
 * (env defaults <- org overlay) and writes an org-level overlay so admins can tune rate limits,
 * caching, and security from the dashboard without an env change + restart. Infra settings
 * (storage/cache/bus backends, auth strategy) are NOT here — those wire at boot. Changes apply
 * within the policy-resolution cache TTL (~30s); the caller's own cache is busted immediately.
 */
import {
  type AuthPrincipal,
  type CacheStore,
  type EffectivePolicy,
  type Policy,
  type PolicyRepository,
  type Clock,
  systemClock,
} from '@promptshield/core';
import type { PolicyService } from './policy.service';
import { newId } from '../utils/id';

export interface PolicyPatch {
  rateLimit?: { requestsPerMin?: number };
  cache?: {
    enabled?: boolean;
    ttlSeconds?: number;
    scope?: EffectivePolicy['cache']['scope'];
    semantic?: boolean;
    semanticThreshold?: number;
  };
  security?: {
    enabled?: boolean;
    onViolation?: EffectivePolicy['security']['onViolation'];
    scanResponses?: boolean;
    injectionLlm?: boolean;
    piiNer?: boolean;
    secretsScanner?: boolean;
    fusion?: boolean;
  };
}

export class SettingsService {
  constructor(
    private readonly repo: PolicyRepository,
    private readonly policyService: PolicyService,
    private readonly cache: CacheStore,
    private readonly clock: Clock = systemClock,
  ) {}

  /** The caller's effective policy right now (what requests actually use). */
  async getPolicy(principal: AuthPrincipal): Promise<EffectivePolicy> {
    return this.policyService.resolve(principal);
  }

  /** Merge a patch into the org-level default overlay and re-resolve. */
  async updatePolicy(principal: AuthPrincipal, patch: PolicyPatch): Promise<EffectivePolicy> {
    const now = this.clock.now();
    const existing = await this.repo.getOrgPolicy(principal.organizationId);
    const merged: Policy = {
      id: existing?.id ?? newId('pol'),
      organizationId: principal.organizationId,
      projectId: null,
      name: existing?.name ?? 'org-default',
      rateLimit: { ...existing?.rateLimit, ...clean(patch.rateLimit) },
      cache: { ...existing?.cache, ...clean(patch.cache) },
      security: { ...existing?.security, ...clean(patch.security) },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.repo.upsertOrgPolicy(merged);
    // Bust the caller's resolved-policy cache so they see the change immediately; other
    // scopes refresh within the resolution TTL.
    await this.cache
      .delete(`policy:${principal.organizationId}:${principal.projectId}`)
      .catch(() => undefined);
    return this.policyService.resolve(principal);
  }
}

/** Drop undefined keys so a partial patch never overwrites a set value with undefined. */
function clean<T extends object | undefined>(obj: T): Partial<NonNullable<T>> {
  if (!obj) return {};
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<
    NonNullable<T>
  >;
}
