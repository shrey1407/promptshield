import { describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import type { AuthPrincipal, AuthStrategy } from '@promptshield/core';
import { authenticate, extractToken } from './authenticate';

const principal: AuthPrincipal = {
  organizationId: 'org_1',
  projectId: 'proj_1',
  apiKeyId: 'key_1',
  userId: 'user_1',
  role: 'member',
  scopes: ['chat'],
  allowedProviders: null,
};

/** Accepts exactly one token. */
const strategy: AuthStrategy = {
  authenticate: async (token) => (token === 'psk_good' ? principal : null),
};

const reqWith = (headers: Record<string, string>) =>
  ({ header: (name: string) => headers[name.toLowerCase()] }) as unknown as Request;

async function run(headers: Record<string, string>) {
  const res = { locals: {} as Record<string, unknown> } as unknown as Response;
  let error: unknown;
  await authenticate(strategy)(reqWith(headers), res, (err?: unknown) => {
    error = err;
  });
  return { principal: res.locals.principal, error };
}

describe('authenticate', () => {
  it('accepts a Bearer token', async () => {
    expect((await run({ authorization: 'Bearer psk_good' })).principal).toEqual(principal);
  });

  it('accepts x-api-key, the header Anthropic SDKs send', async () => {
    expect((await run({ 'x-api-key': 'psk_good' })).principal).toEqual(principal);
  });

  it('prefers Bearer when both headers are present', () => {
    expect(extractToken(reqWith({ authorization: 'Bearer psk_a', 'x-api-key': 'psk_b' }))).toBe(
      'psk_a',
    );
  });

  it('falls back to x-api-key when Authorization is not a Bearer token', () => {
    expect(extractToken(reqWith({ authorization: 'Basic abc', 'x-api-key': 'psk_b' }))).toBe(
      'psk_b',
    );
  });

  it('rejects a missing token', async () => {
    const { principal: p, error } = await run({});
    expect(p).toBeUndefined();
    expect(error).toMatchObject({ httpStatus: 401 });
  });

  it('rejects an unknown token sent via x-api-key', async () => {
    const { principal: p, error } = await run({ 'x-api-key': 'psk_bad' });
    expect(p).toBeUndefined();
    expect(error).toMatchObject({ httpStatus: 401 });
  });
});
