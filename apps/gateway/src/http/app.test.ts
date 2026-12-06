/**
 * Control-plane guards exercised through the real Express app on an in-memory container: auth,
 * RBAC, validation and error mapping as a client sees them. Nothing here reaches a provider —
 * every request is rejected first, or runs against the in-process mock.
 */
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type AlertInput,
  type AuthPrincipal,
  type Role,
  SYSTEM_ORGANIZATION_ID,
} from '@promptshield/core';
import { ensureAdminUser } from '../bootstrap';
import { loadConfig } from '../config';
import { buildContainer, type Container } from '../container';
import { createApp } from './app';

/** The tenant ensureAdminUser seeds: org_dev / proj_dev, owner user_dev. */
const OWNER: AuthPrincipal = {
  organizationId: 'org_dev',
  projectId: 'proj_dev',
  apiKeyId: 'key_test',
  userId: 'user_dev',
  role: 'owner',
  scopes: ['chat', 'embeddings', 'completions'],
  allowedProviders: null,
};

let c: Container;
let base: string;
let stop: () => Promise<void>;

beforeAll(async () => {
  c = await buildContainer(
    loadConfig({
      STORAGE: 'memory',
      CACHE: 'memory',
      EVENT_BUS: 'memory',
      HEALTH_PROBE_ENABLED: 'false',
      DEFAULT_PROVIDER: 'mock',
      LOG_LEVEL: 'fatal',
      SECURITY_FUSION: 'true',
      SECURITY_FUSION_ADAPTIVE: 'true',
    }),
  );
  await ensureAdminUser(c.repos, { email: 'admin@test.local', password: 'admin-test-password' });
  const server = createApp(c).listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = async () => {
    await new Promise((resolve) => server.close(resolve));
    await c.close();
  };
});

afterAll(() => stop());

/** An API key in the dev tenant with `role`, owned by `userId` (default: the owner). */
async function keyWith(role: Role, opts: { allowedProviders?: string[]; userId?: string } = {}) {
  const { apiKey, secret } = await c.apiKeyService.create(
    { ...OWNER, userId: opts.userId ?? OWNER.userId },
    { name: `${role} key`, role, allowedProviders: opts.allowedProviders ?? null },
  );
  return { id: apiKey.id, token: secret };
}

async function call(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; raw?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

const alert = (organizationId: string, dedupeKey: string): AlertInput => ({
  organizationId,
  type: 'test',
  severity: 'warning',
  message: dedupeKey,
  context: {},
  dedupeKey,
});

describe('request bodies the JSON parser rejects', () => {
  it('answers malformed JSON with a clean 400 instead of a logged 500', async () => {
    const logged = vi.spyOn(c.logger, 'error');
    const res = await call('POST', '/v1/chat', { raw: '{"messages": [' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      type: 'invalid_request',
      code: 'INVALID_REQUEST',
      message: 'request body is not valid JSON',
      correlationId: expect.any(String),
    });
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it('answers an oversize body with 413', async () => {
    const res = await call('POST', '/v1/chat', {
      raw: JSON.stringify({ pad: 'x'.repeat(3 * 1024 * 1024) }),
    });
    expect(res.status).toBe(413);
    expect(res.body.error).toMatchObject({ type: 'payload_too_large', code: 'PAYLOAD_TOO_LARGE' });
  });
});

describe('alerts', () => {
  it("lists gateway-wide alerts alongside the org's own, never another org's", async () => {
    await c.repos.alerts.record(alert(SYSTEM_ORGANIZATION_ID, 'health:openai'), 300);
    await c.repos.alerts.record(alert('org_dev', 'ratelimit:key_1'), 300);
    await c.repos.alerts.record(alert('org_other', 'ratelimit:key_1'), 300);

    const res = await call('GET', '/api/alerts', { token: (await keyWith('viewer')).token });
    expect(res.status).toBe(200);
    const orgs = new Set(
      (res.body as Array<{ organizationId: string }>).map((a) => a.organizationId),
    );
    expect([...orgs].sort()).toEqual(['org_dev', SYSTEM_ORGANIZATION_ID]);
  });

  it("404s an update to another org's alert; only admins can change gateway-wide ones", async () => {
    const member = (await keyWith('member')).token;
    const admin = (await keyWith('admin')).token;
    const { alert: theirs } = await c.repos.alerts.record(alert('org_other', 'theirs'), 300);
    const { alert: global } = await c.repos.alerts.record(
      alert(SYSTEM_ORGANIZATION_ID, 'low-credits:x'),
      300,
    );

    expect(
      (
        await call('PATCH', `/api/alerts/${theirs.id}`, {
          token: admin,
          body: { status: 'resolved' },
        })
      ).status,
    ).toBe(404);
    // A gateway-wide alert is shared by every tenant: a member of one org can't silence it for all.
    expect(
      (
        await call('PATCH', `/api/alerts/${global.id}`, {
          token: member,
          body: { status: 'acknowledged' },
        })
      ).status,
    ).toBe(404);
    const acked = await call('PATCH', `/api/alerts/${global.id}`, {
      token: admin,
      body: { status: 'acknowledged' },
    });
    expect(acked.status).toBe(200);
    expect(acked.body.status).toBe('acknowledged');
  });
});

describe('dashboard sessions follow the live user record', () => {
  const login = (email: string, password: string) =>
    call('POST', '/api/auth/login', { body: { email, password } });

  it("rejects a deleted user's session before it expires", async () => {
    await c.userService.create(OWNER, {
      email: 'leaver@test.local',
      password: 'leaver-password',
      role: 'member',
    });
    const session = await login('leaver@test.local', 'leaver-password');
    expect(session.status).toBe(200);

    const owner = await keyWith('owner');
    expect(
      (await call('DELETE', `/api/users/${session.body.user.id}`, { token: owner.token })).status,
    ).toBe(200);
    expect((await call('GET', '/api/auth/me', { token: session.body.token })).status).toBe(401);
  });

  it("applies the user's current role, not the one the session was issued with", async () => {
    await c.userService.create(OWNER, {
      email: 'demoted@test.local',
      password: 'demoted-password',
      role: 'admin',
    });
    const session = await login('demoted@test.local', 'demoted-password');
    await c.repos.users.update(session.body.user.id, { role: 'viewer' });

    expect((await call('GET', '/api/auth/me', { token: session.body.token })).body.role).toBe(
      'viewer',
    );
    expect((await call('GET', '/api/keys', { token: session.body.token })).status).toBe(403);
  });
});

describe('rank checks', () => {
  it('403s an admin removing the owner or revoking an owner key', async () => {
    const secondAdmin = await c.userService.create(OWNER, {
      email: 'second-admin@test.local',
      password: 'second-admin-password',
      role: 'admin',
    });
    const admin = await keyWith('admin', { userId: secondAdmin.id });
    const ownerKey = await keyWith('owner');

    const removeOwner = await call('DELETE', `/api/users/${OWNER.userId}`, { token: admin.token });
    expect(removeOwner.status).toBe(403);
    expect(removeOwner.body.error.code).toBe('FORBIDDEN');
    expect((await call('DELETE', `/api/keys/${ownerKey.id}`, { token: admin.token })).status).toBe(
      403,
    );
    expect((await call('GET', '/api/auth/me', { token: ownerKey.token })).status).toBe(200);
  });
});

describe('security feedback', () => {
  it('takes one label per user per event and 409s a replay without moving the threshold', async () => {
    await c.repos.securityEvents.insert({
      id: 'sev_http_1',
      correlationId: 'corr_http_1',
      organizationId: 'org_dev',
      projectId: 'proj_dev',
      apiKeyId: 'key_x',
      userId: 'user_x',
      provider: 'mock',
      model: 'mock-1',
      action: 'redact',
      severity: 'medium',
      categories: [{ category: 'email', count: 1 }],
      fusedScore: 0.7,
      topCategory: 'email',
      createdAt: new Date(),
    });
    const { token } = await keyWith('member');
    const label = () =>
      call('POST', '/api/security/events/sev_http_1/feedback', { token, body: { label: 'fp' } });

    expect((await label()).status).toBe(200);
    const replay = await label();
    expect(replay.status).toBe(409);
    expect(replay.body.error).toMatchObject({ type: 'conflict', code: 'ALREADY_LABELLED' });

    const thresholds = await call('GET', '/api/security/thresholds', { token });
    expect(thresholds.body).toEqual([expect.objectContaining({ category: 'email', samples: 1 })]);
  });
});

describe('explain + compare + eval guards', () => {
  it('requires member+ for /api/logs/explain', async () => {
    const { token } = await keyWith('viewer');
    const res = await call('POST', '/api/logs/explain', {
      token,
      body: { error: { type: 'provider_error' } },
    });
    expect(res.status).toBe(403);
  });

  it('caps the error text an explain request can forward to a model', async () => {
    const { token } = await keyWith('member');
    const res = await call('POST', '/api/logs/explain', {
      token,
      body: { error: { message: 'x'.repeat(4_001) } },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('error.message');
  });

  it("403s compare and eval targets outside the key's provider allowlist", async () => {
    const member = await keyWith('member', { allowedProviders: ['mock'] });
    const messages = [{ role: 'user', content: 'hello' }];
    const denied = await call('POST', '/api/compare', {
      token: member.token,
      body: {
        messages,
        targets: [
          { provider: 'mock', model: 'mock-1' },
          { provider: 'openai', model: 'gpt-4o-mini' },
        ],
      },
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toContain('openai');

    const allowed = await call('POST', '/api/compare', {
      token: member.token,
      body: {
        messages,
        targets: [
          { provider: 'mock', model: 'mock-1' },
          { provider: 'mock', model: 'mock-1' },
        ],
        samples: 1,
        summarize: false,
      },
    });
    expect(allowed.status).toBe(200);

    const admin = await keyWith('admin', { allowedProviders: ['mock'] });
    const evalRun = await call('POST', '/api/eval/run', {
      token: admin.token,
      body: { targets: [{ provider: 'openai', model: 'gpt-4o-mini' }] },
    });
    expect(evalRun.status).toBe(403);
  });
});

describe('audio transcription provider', () => {
  it('rejects an unsupported ?provider= before any credential is read or sent', async () => {
    vi.stubEnv('MYSECRET_API_KEY', 'sk-must-never-leave-the-gateway');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const { token } = await keyWith('owner');
      for (const provider of ['mysecret', 'constructor', 'mock']) {
        const res = await call('POST', `/v1/audio/transcriptions?provider=${provider}`, { token });
        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('provider must be one of: openai, groq');
      }
      const outbound = fetchSpy.mock.calls
        .map(([input]) => (input instanceof Request ? input.url : String(input)))
        .filter((url) => !url.startsWith(base));
      expect(outbound).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("403s a transcription provider outside the key's allowlist", async () => {
    const { token } = await keyWith('member', { allowedProviders: ['groq'] });
    const res = await call('POST', '/v1/audio/transcriptions?provider=openai', { token });
    expect(res.status).toBe(403);
  });
});
