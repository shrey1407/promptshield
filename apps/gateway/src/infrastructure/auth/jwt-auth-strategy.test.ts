import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@promptshield/core';
import { signJwt } from '../../utils/auth';
import { InMemoryUserRepository } from '../memory/in-memory-repositories';
import { JwtAuthStrategy } from './jwt-auth-strategy';

const SECRET = 'jwt-strategy-test-secret';
let now = 1_700_000_000_000;
const clock = { now: () => new Date(now) };

const user = (patch: Partial<User> = {}): User => ({
  id: 'user_1',
  organizationId: 'org_1',
  email: 'u@example.com',
  name: 'u',
  role: 'admin',
  createdAt: new Date(now),
  ...patch,
});

/** A session token as AuthService mints it at login (role baked in at that moment). */
const sessionToken = (claims: Record<string, unknown> = {}) =>
  signJwt(
    { org: 'org_1', project: 'proj_1', sub: 'user_1', role: 'admin', ...claims },
    SECRET,
    12 * 3600,
    now,
  );

async function setup(...seed: User[]) {
  const users = new InMemoryUserRepository();
  for (const u of seed) await users.insert(u);
  return { users, strategy: new JwtAuthStrategy(SECRET, users, clock) };
}

describe('JwtAuthStrategy — a session follows the live user record', () => {
  beforeEach(() => {
    now = 1_700_000_000_000;
  });

  it('accepts a valid session for an existing user', async () => {
    const { strategy } = await setup(user());
    expect(await strategy.authenticate(sessionToken())).toMatchObject({
      organizationId: 'org_1',
      projectId: 'proj_1',
      userId: 'user_1',
      role: 'admin',
    });
  });

  it('rejects the session of a deleted user before the token expires', async () => {
    const { strategy } = await setup();
    expect(await strategy.authenticate(sessionToken())).toBeNull();
  });

  it("uses the user's current role, not the one baked into the token", async () => {
    const { strategy } = await setup(user({ role: 'viewer' }));
    const principal = await strategy.authenticate(sessionToken({ role: 'owner' }));
    expect(principal?.role).toBe('viewer');
  });

  it("rejects a token whose org doesn't match the user's org", async () => {
    const { strategy } = await setup(user({ organizationId: 'org_2' }));
    expect(await strategy.authenticate(sessionToken())).toBeNull();
  });

  it('caches the lookup for ~30s, then picks up a deletion', async () => {
    const { users, strategy } = await setup(user());
    const findById = vi.spyOn(users, 'findById');
    const token = sessionToken();

    expect(await strategy.authenticate(token)).not.toBeNull();
    await users.delete('user_1');
    expect(await strategy.authenticate(token)).not.toBeNull(); // served from the cache
    expect(findById).toHaveBeenCalledTimes(1);

    now += 31_000;
    expect(await strategy.authenticate(token)).toBeNull();
    expect(findById).toHaveBeenCalledTimes(2);
  });

  it("doesn't look anyone up for a token that fails verification", async () => {
    const { users, strategy } = await setup(user());
    const findById = vi.spyOn(users, 'findById');
    const forged = signJwt(
      { org: 'org_1', sub: 'user_1', role: 'owner' },
      'not-the-secret',
      3600,
      now,
    );
    expect(await strategy.authenticate(forged)).toBeNull();
    expect(findById).not.toHaveBeenCalled();
  });
});
