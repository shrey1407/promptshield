/**
 * AuthService — dashboard/operator login. Verifies a user's email + password and mints a
 * short-lived HS256 session JWT whose claims match JwtAuthStrategy, so the same token then
 * authenticates every /api/* call. This is the human-login plane, distinct from the long-lived
 * `psk_` API keys apps use for /v1/* inference. SSO/OIDC would replace this behind the same seam.
 */
import {
  type Clock,
  type UserRepository,
  UnauthorizedError,
  systemClock,
} from '@promptshield/core';
import { signJwt, verifyPassword } from '../utils/auth';

export interface LoginResult {
  token: string;
  expiresAt: string;
  user: { id: string; email: string; name: string; role: string; organizationId: string };
}

export class AuthService {
  constructor(
    private readonly users: UserRepository,
    private readonly jwtSecret: string,
    private readonly sessionTtlSeconds: number,
    private readonly clock: Clock = systemClock,
  ) {}

  async login(email: string, password: string): Promise<LoginResult> {
    const user = await this.users.findByEmail(email);
    // Verify even when the user is missing (dummy hash) to avoid leaking which emails exist.
    const ok = await verifyPassword(password, user?.passwordHash ?? 'scrypt:0:0');
    if (!user || !ok) throw new UnauthorizedError('invalid email or password');

    const nowMs = this.clock.now().getTime();
    const token = signJwt(
      {
        org: user.organizationId,
        project: user.projectId, // attribute session traffic to the user's real project, not the org
        sub: user.id,
        role: user.role,
        scopes: ['chat', 'embeddings', 'completions'],
        jti: `sess_${user.id}`,
      },
      this.jwtSecret,
      this.sessionTtlSeconds,
      nowMs,
    );
    return {
      token,
      expiresAt: new Date(nowMs + this.sessionTtlSeconds * 1000).toISOString(),
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        organizationId: user.organizationId,
      },
    };
  }
}
