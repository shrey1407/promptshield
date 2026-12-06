/**
 * JWT auth strategy (HS256, dependency-free) — verifies a signed control-plane token, then resolves
 * the user it names so a session can't outlive its user: a deleted user or an org mismatch is
 * rejected, and the role comes from the user's current record rather than the token. Lookups are
 * cached for USER_CACHE_TTL_MS, so a deletion or role change applies within that window instead
 * of when the token expires. This is the seam for SSO/OIDC: swap in an RS256/JWKS verifier behind
 * the same AuthStrategy port. Claims: org, project, sub (user), role, scopes, providers.
 * See docs/15-development-plan.md (P5.6).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type AuthPrincipal,
  type AuthStrategy,
  type Clock,
  type Role,
  type UserRepository,
  systemClock,
} from '@promptshield/core';

const USER_CACHE_TTL_MS = 30_000;

interface JwtClaims {
  org?: string;
  project?: string;
  sub?: string;
  role?: Role;
  scopes?: string[];
  providers?: string[] | null;
  jti?: string;
  exp?: number;
}

/** The slice of a user a session needs; null = the user no longer exists. */
type SessionUser = { organizationId: string; role: Role } | null;

export class JwtAuthStrategy implements AuthStrategy {
  // Keyed by user id from signature-verified tokens only, so callers can't grow it at will.
  private readonly userCache = new Map<string, { user: SessionUser; expiresAt: number }>();

  constructor(
    private readonly secret: string,
    private readonly users: UserRepository,
    private readonly clock: Clock = systemClock,
  ) {}

  async authenticate(token: string): Promise<AuthPrincipal | null> {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts as [string, string, string];

    const expected = createHmac('sha256', this.secret)
      .update(`${header}.${payload}`)
      .digest('base64url');
    if (!safeEqual(signature, expected)) return null;

    let claims: JwtClaims;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as JwtClaims;
    } catch {
      return null;
    }
    // Require an expiry and enforce it — a token without exp must not live forever.
    if (!claims.exp || claims.exp * 1000 < this.clock.now().getTime()) return null;
    if (!claims.org || !claims.sub) return null;

    const user = await this.currentUser(claims.sub);
    if (!user || user.organizationId !== claims.org) return null;

    return {
      organizationId: claims.org,
      projectId: claims.project ?? claims.org,
      apiKeyId: claims.jti ?? `jwt:${claims.sub}`,
      userId: claims.sub,
      role: user.role,
      scopes: claims.scopes ?? ['chat', 'embeddings'],
      allowedProviders: claims.providers ?? null,
    };
  }

  /** The user's current org + role, cached briefly (misses too, so a revoked token stays cheap). */
  private async currentUser(id: string): Promise<SessionUser> {
    const now = this.clock.now().getTime();
    const cached = this.userCache.get(id);
    if (cached && cached.expiresAt > now) return cached.user;

    const found = await this.users.findById(id);
    const user: SessionUser = found
      ? { organizationId: found.organizationId, role: found.role }
      : null;
    this.userCache.set(id, { user, expiresAt: now + USER_CACHE_TTL_MS });
    return user;
  }
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
