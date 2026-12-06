import { describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import type {
  AuthPrincipal,
  DomainEvent,
  EffectivePolicy,
  EventBus,
  SecurityPolicy,
} from '@promptshield/core';
import { SecurityBlockedError } from '@promptshield/core';
import {
  InMemoryDetectorRegistry,
  registerBuiltInDetectors,
} from '../../infrastructure/security/detectors';
import { SecurityService } from '../../services/security.service';
import { securityScan } from './security-scan';

const registry = new InMemoryDetectorRegistry();
registerBuiltInDetectors(registry);

const principal: AuthPrincipal = {
  organizationId: 'org',
  projectId: 'proj',
  apiKeyId: 'key',
  userId: 'user',
  role: 'owner',
  scopes: ['embeddings'],
  allowedProviders: null,
};

function policy(onViolation: SecurityPolicy['onViolation']): EffectivePolicy {
  return {
    rateLimit: { requestsPerMin: 100 },
    cache: {
      enabled: false,
      ttlSeconds: 60,
      scope: 'project',
      semantic: false,
      semanticThreshold: 0.95,
    },
    security: {
      enabled: true,
      onViolation,
      detectors: [],
      scanResponses: false,
      injectionLlm: false,
      piiNer: false,
      secretsScanner: false,
      fusion: false,
    },
  };
}

/** Run the middleware over `body`; resolves with what it passed to next() and the events it emitted. */
async function run(body: unknown, onViolation: SecurityPolicy['onViolation'] = 'redact') {
  const events: DomainEvent[] = [];
  const bus: EventBus = { publish: async (e) => void events.push(e), subscribe: () => undefined };
  const req = { body } as Request;
  const res = {
    locals: { policy: policy(onViolation), principal, correlationId: 'c1' },
  } as unknown as Response;
  const err = await new Promise<unknown>((resolve) => {
    void securityScan(new SecurityService(registry), bus, 'mock')(req, res, resolve);
  });
  return { err, events, body: req.body as Record<string, unknown> };
}

describe('securityScan middleware (embeddings)', () => {
  it('scans `input` even when the body also carries an empty `messages` array (was a bypass)', async () => {
    const { body, events } = await run({
      model: 'm',
      input: 'mail alice@example.com',
      messages: [],
    });
    expect(body.input).toBe('mail [REDACTED:email]');
    expect(events.map((e) => e.name)).toEqual(['security.violation']);
  });

  it('scans and redacts each string of an array input, in place', async () => {
    const { body } = await run({ model: 'm', input: ['clean text', 'reach bob@example.org'] });
    expect(body.input).toEqual(['clean text', 'reach [REDACTED:email]']);
  });

  it('blocks on `input` in block mode', async () => {
    const { err } = await run(
      { model: 'm', input: 'mail alice@example.com', messages: [{ role: 'user', content: 'hi' }] },
      'block',
    );
    expect(err).toBeInstanceOf(SecurityBlockedError);
  });

  it('leaves non-string items untouched', async () => {
    const { body } = await run({ model: 'm', input: [[101, 102], 'mail alice@example.com'] });
    expect(body.input).toEqual([[101, 102], 'mail [REDACTED:email]']);
  });
});
