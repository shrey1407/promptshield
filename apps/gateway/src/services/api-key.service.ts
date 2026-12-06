/**
 * ApiKeyService — issue, list, and revoke gateway API keys within a tenant. The raw secret is
 * generated here, returned to the caller exactly once, and only its sha-256 hash + prefix are
 * stored (mirrors the dev-key seeding in bootstrap.ts). Keys are scoped to the creator's
 * organization/project/user. See docs/06-api-design.md.
 */
import { randomBytes } from 'node:crypto';
import {
  type ApiKey,
  type ApiKeyRepository,
  type ApiKeyScope,
  type AuthPrincipal,
  type CacheStore,
  type Clock,
  type ProviderName,
  type Role,
  ForbiddenError,
  NotFoundError,
  roleAllows,
  systemClock,
} from '@promptshield/core';
import { newId, sha256 } from '../utils/id';
const ALL_SCOPES: ApiKeyScope[] = ['chat', 'embeddings', 'completions'];

export interface CreateApiKeyInput {
  name: string;
  role?: Role;
  scopes?: ApiKeyScope[];
  allowedProviders?: ProviderName[] | null;
  expiresAt?: string | null;
}

/** An ApiKey without its secret hash — safe to return from the API. */
export type MaskedApiKey = Omit<ApiKey, 'hash'>;

export class ApiKeyService {
  constructor(
    private readonly repo: ApiKeyRepository,
    private readonly cache: CacheStore,
    private readonly clock: Clock = systemClock,
  ) {}

  /** Issue a new key. Returns the masked record plus the one-time raw secret. */
  async create(
    principal: AuthPrincipal,
    input: CreateApiKeyInput,
  ): Promise<{ apiKey: MaskedApiKey; secret: string }> {
    const secret = `psk_${randomBytes(24).toString('hex')}`;
    // A key can't out-rank its creator (no privilege escalation).
    const requested = input.role ?? 'member';
    // Cap the key's role at the creator's — never mint a more-privileged key.
    const role: Role = roleAllows(principal.role, requested) ? requested : principal.role;
    const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : ALL_SCOPES;

    const record: ApiKey = {
      id: newId('key'),
      organizationId: principal.organizationId,
      projectId: principal.projectId,
      userId: principal.userId,
      name: input.name,
      role,
      prefix: secret.slice(0, 12),
      hash: sha256(secret),
      scopes,
      allowedProviders: input.allowedProviders ?? null,
      status: 'active',
      createdAt: this.clock.now(),
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      lastUsedAt: null,
    };
    await this.repo.insert(record);
    return { apiKey: mask(record), secret };
  }

  async list(organizationId: string): Promise<MaskedApiKey[]> {
    const keys = await this.repo.listByOrganization(organizationId);
    return keys.map(mask);
  }

  /** Soft-revoke (status → revoked). Takes effect within the auth cache TTL (~30s). */
  async revoke(principal: AuthPrincipal, id: string): Promise<MaskedApiKey> {
    const existing = await this.repo.findById(id);
    if (!existing || existing.organizationId !== principal.organizationId) {
      throw new NotFoundError(`api key '${id}' not found`);
    }
    // Same cap as create: an admin can't revoke an owner's key.
    const keyRole = existing.role ?? 'member';
    if (!roleAllows(principal.role, keyRole)) {
      throw new ForbiddenError(
        `a ${principal.role} cannot revoke a key with the '${keyRole}' role`,
      );
    }
    const updated = await this.repo.update(id, { status: 'revoked' });
    // Best-effort: drop the cached principal so revocation is immediate, not TTL-bound.
    await this.cache.delete(`auth:key:${existing.hash}`).catch(() => undefined);
    return mask(updated ?? { ...existing, status: 'revoked' });
  }
}

function mask(key: ApiKey): MaskedApiKey {
  const { hash: _hash, ...rest } = key;
  return rest;
}
