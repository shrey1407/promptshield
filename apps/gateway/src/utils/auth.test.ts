import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { hashPassword, signJwt, verifyPassword } from './auth';
import { JwtAuthStrategy } from '../infrastructure/auth/jwt-auth-strategy';
import { InMemoryUserRepository } from '../infrastructure/memory/in-memory-repositories';

const SECRET = 'test-secret-abc';
const NOW = 1_700_000_000_000; // fixed ms
const fixedClock = { now: () => new Date(NOW) };

describe('password hashing', () => {
  it('accepts the correct password and rejects a wrong one', async () => {
    const stored = await hashPassword('hunter2');
    expect(await verifyPassword('hunter2', stored)).toBe(true);
    expect(await verifyPassword('Hunter2', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('produces a unique salt per hash (same password → different hash)', async () => {
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });

  it('rejects a missing or malformed stored hash', async () => {
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', undefined)).toBe(false);
    expect(await verifyPassword('x', 'not-a-scrypt-string')).toBe(false);
    expect(await verifyPassword('x', 'scrypt:onlysalt')).toBe(false);
  });

  it('does not block the event loop while hashing', async () => {
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    await Promise.all(Array.from({ length: 8 }, () => hashPassword('pw')));
    clearInterval(timer);
    // scryptSync would starve the timer for the whole batch; async scrypt lets it keep firing.
    expect(ticks).toBeGreaterThan(0);
  });
});

describe('JWT sign ↔ verify roundtrip (the login → session → api-auth chain)', () => {
  const users = new InMemoryUserRepository();
  void users.insert({
    id: 'user_1',
    organizationId: 'org_1',
    email: 'u@x.com',
    name: 'u',
    role: 'owner',
    createdAt: new Date(NOW),
  });
  const strategy = new JwtAuthStrategy(SECRET, users, fixedClock);

  it('a freshly signed token maps to the expected principal', async () => {
    const token = signJwt(
      {
        org: 'org_1',
        project: 'proj_1',
        sub: 'user_1',
        role: 'owner',
        scopes: ['chat', 'embeddings'],
      },
      SECRET,
      3600,
      NOW,
    );
    const p = await strategy.authenticate(token);
    expect(p).not.toBeNull();
    expect(p!.organizationId).toBe('org_1');
    expect(p!.projectId).toBe('proj_1');
    expect(p!.userId).toBe('user_1');
    expect(p!.role).toBe('owner');
    expect(p!.scopes).toEqual(['chat', 'embeddings']);
  });

  it('rejects a token signed with a different secret', async () => {
    const token = signJwt({ org: 'o', sub: 's', role: 'member' }, 'other-secret', 3600, NOW);
    expect(await strategy.authenticate(token)).toBeNull();
  });

  it('rejects a tampered payload (signature no longer matches)', async () => {
    const token = signJwt({ org: 'o', sub: 's', role: 'member' }, SECRET, 3600, NOW);
    const [h, , sig] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ org: 'o', sub: 's', role: 'owner', exp: 9_999_999_999 }),
    ).toString('base64url');
    expect(await strategy.authenticate(`${h}.${forged}.${sig}`)).toBeNull();
  });

  it('rejects an expired token', async () => {
    const token = signJwt({ org: 'o', sub: 's', role: 'member' }, SECRET, 3600, NOW - 7_200_000); // issued 2h ago
    expect(await strategy.authenticate(token)).toBeNull();
  });

  it('rejects a token with no exp claim (must not live forever)', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ org: 'o', sub: 's', role: 'member' })).toString(
      'base64url',
    ); // no exp
    const sig = createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url');
    expect(await strategy.authenticate(`${header}.${payload}.${sig}`)).toBeNull();
  });

  it('rejects a token missing the org claim', async () => {
    const token = signJwt({ sub: 's', role: 'member' }, SECRET, 3600, NOW);
    expect(await strategy.authenticate(token)).toBeNull();
  });
});
