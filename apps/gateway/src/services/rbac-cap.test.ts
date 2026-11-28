import { describe, expect, it } from 'vitest';
import type { AuthPrincipal } from '@promptshield/core';
import { InMemoryApiKeyRepository, InMemoryUserRepository } from '../infrastructure/memory/in-memory-repositories';
import { InMemoryCacheStore } from '../infrastructure/memory/in-memory-cache';
import { ApiKeyService } from './api-key.service';
import { UserService } from './user.service';

const principal = (role: AuthPrincipal['role']): AuthPrincipal => ({
  organizationId: 'org_1',
  projectId: 'proj_1',
  apiKeyId: 'key_1',
  userId: 'user_self',
  role,
  scopes: ['chat'],
  allowedProviders: null,
});

describe('UserService — role cap (anti privilege-escalation)', () => {
  it('caps a new user at the creator’s role', async () => {
    const svc = new UserService(new InMemoryUserRepository());
    const created = await svc.create(principal('member'), { email: 'a@x.com', password: 'secret1', role: 'admin' });
    expect(created.role).toBe('member'); // requested admin, capped to member
  });

  it('lets an owner create an admin', async () => {
    const svc = new UserService(new InMemoryUserRepository());
    const created = await svc.create(principal('owner'), { email: 'b@x.com', password: 'secret1', role: 'admin' });
    expect(created.role).toBe('admin');
  });

  it('inherits the creator’s project and never returns the password hash', async () => {
    const svc = new UserService(new InMemoryUserRepository());
    const created = await svc.create(principal('owner'), { email: 'c@x.com', password: 'secret1' });
    expect(created.projectId).toBe('proj_1');
    expect((created as Record<string, unknown>).passwordHash).toBeUndefined();
  });

  it('refuses to delete yourself', async () => {
    const users = new InMemoryUserRepository();
    const svc = new UserService(users);
    await expect(svc.remove(principal('owner'), 'user_self')).rejects.toThrow();
  });

  it('refuses to delete a user in another org', async () => {
    const users = new InMemoryUserRepository();
    await users.insert({ id: 'u_other', organizationId: 'org_2', email: 'z@x.com', name: 'z', role: 'member', createdAt: new Date() });
    const svc = new UserService(users);
    await expect(svc.remove(principal('owner'), 'u_other')).rejects.toThrow();
  });
});

describe('ApiKeyService — role cap', () => {
  it('caps a key at the creator’s role and returns the secret once', async () => {
    const svc = new ApiKeyService(new InMemoryApiKeyRepository(), new InMemoryCacheStore());
    const { apiKey, secret } = await svc.create(principal('member'), { name: 'app', role: 'admin', allowedProviders: null });
    expect(apiKey.role).toBe('member');
    expect(secret).toMatch(/^psk_/);
    expect((apiKey as Record<string, unknown>).hash).toBeUndefined(); // never leaks the hash
  });
});
