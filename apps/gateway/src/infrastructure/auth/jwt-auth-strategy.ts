/**
 * JWT auth strategy (HS256, dependency-free) — verifies a signed control-plane token and maps
 * its claims to a principal. This is the seam for SSO/OIDC: swap in an RS256/JWKS verifier
 * behind the same AuthStrategy port. Claims: org, project, sub (user), role, scopes, providers.
 * See docs/15-development-plan.md (P5.6).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { type AuthPrincipal, type AuthStrategy, type Clock, type Role, systemClock } from '@promptshield/core';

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

export class JwtAuthStrategy implements AuthStrategy {
  constructor(
    private readonly secret: string,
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

    return {
      organizationId: claims.org,
      projectId: claims.project ?? claims.org,
      apiKeyId: claims.jti ?? `jwt:${claims.sub}`,
      userId: claims.sub,
      role: claims.role ?? 'member',
      scopes: claims.scopes ?? ['chat', 'embeddings'],
      allowedProviders: claims.providers ?? null,
    };
  }
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
