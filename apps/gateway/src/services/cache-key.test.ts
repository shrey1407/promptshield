import { describe, expect, it } from 'vitest';
import type { AuthPrincipal, NormalizedChatRequest } from '@promptshield/core';
import { cacheKey, semanticKey } from './cache-key';

const principal: AuthPrincipal = {
  organizationId: 'org',
  projectId: 'proj',
  apiKeyId: 'key',
  userId: 'user',
  role: 'owner',
  scopes: ['chat'],
  allowedProviders: null,
};

const base = (over: Partial<NormalizedChatRequest> = {}): NormalizedChatRequest => ({
  provider: 'mock',
  model: 'mock-1',
  messages: [
    { role: 'system', content: 'Answer in French.' },
    { role: 'user', content: 'What is the capital of France' },
  ],
  params: { temperature: 0, maxTokens: 256 },
  ...over,
});

const exact = (req: NormalizedChatRequest) => cacheKey('project', principal, req);
const semScope = (req: NormalizedChatRequest) => semanticKey('project', principal, req)?.scope;

describe('cacheKey (exact)', () => {
  it('is stable for identical requests', () => {
    expect(exact(base())).toBe(exact(base()));
  });

  it('includes the routing candidates — a request routed to openai never gets mock’s cached reply', () => {
    const routed = base({
      routing: { candidates: [{ provider: 'openai', model: 'gpt-4o-mini' }] },
    });
    expect(exact(routed)).not.toBe(exact(base()));
  });

  it('includes the strategy and candidate order', () => {
    const candidates = [
      { provider: 'openai', model: 'gpt-4o-mini' },
      { provider: 'groq', model: 'llama-3.1-8b-instant' },
    ];
    const cheapest = exact(base({ routing: { strategy: 'cheapest', candidates } }));
    expect(exact(base({ routing: { strategy: 'fastest', candidates } }))).not.toBe(cheapest);
    expect(
      exact(base({ routing: { strategy: 'cheapest', candidates: [...candidates].reverse() } })),
    ).not.toBe(cheapest);
  });

  it('ignores a strategy without candidates (routing is then just the primary target)', () => {
    expect(exact(base({ routing: { strategy: 'fastest' } }))).toBe(exact(base()));
  });
});

describe('semanticKey', () => {
  it('compares only the final user turn', () => {
    const key = semanticKey('project', principal, base());
    expect(key?.text).toBe('What is the capital of France');
  });

  it('puts a paraphrase of the last user turn in the same scope', () => {
    const paraphrase = base({
      messages: [
        { role: 'system', content: 'Answer in French.' },
        { role: 'user', content: 'what is the capital of France?' },
      ],
    });
    expect(semScope(paraphrase)).toBe(semScope(base()));
  });

  it('never shares a scope across system prompt, model, provider, routing or params', () => {
    const scope = semScope(base());
    const variants: NormalizedChatRequest[] = [
      base({ messages: [{ role: 'system', content: 'Answer in English.' }, base().messages[1]!] }),
      base({ model: 'mock-2' }),
      base({ provider: 'openai', model: 'mock-1' }),
      base({ routing: { candidates: [{ provider: 'openai', model: 'gpt-4o-mini' }] } }),
      base({ params: { temperature: 0, maxTokens: 64 } }),
      base({ params: { temperature: 0, maxTokens: 256, topP: 0.5 } }),
      base({ params: { temperature: 0, maxTokens: 256, stop: ['\n'] } }),
    ];
    for (const v of variants) expect(semScope(v)).not.toBe(scope);
  });

  it('keys earlier turns exactly (different history ⇒ different scope)', () => {
    const history = (assistant: string) =>
      base({
        messages: [
          { role: 'user', content: 'Pick a city' },
          { role: 'assistant', content: assistant },
          { role: 'user', content: 'What is its population' },
        ],
      });
    expect(semScope(history('Paris'))).not.toBe(semScope(history('Tokyo')));
  });

  it('returns null when there is no user turn to compare', () => {
    expect(
      semanticKey('project', principal, base({ messages: [{ role: 'system', content: 'x' }] })),
    ).toBeNull();
  });
});
