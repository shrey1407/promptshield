import { describe, expect, it, vi } from 'vitest';
import {
  type CredentialResolver,
  type NormalizedChatResponse,
  type ProviderAdapter,
  ForbiddenError,
  ProviderError,
} from '@promptshield/core';
import { InMemoryProviderRegistry, MockAdapter } from '@promptshield/providers';
import { pickAssistant } from './assistant';
import { ComparisonService } from './comparison.service';
import { ErrorExplainerService } from './error-explainer';

/** A chat provider that answers with its own name — and records whether it was ever asked. */
function stubProvider(name: string, model: string) {
  const chat = vi.fn(async (): Promise<NormalizedChatResponse> => ({
    message: { role: 'assistant', content: `answer from ${name}` },
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    finishReason: 'stop',
  }));
  const adapter = { name, chat, listModels: () => [{ id: model }] } as unknown as ProviderAdapter;
  return { adapter, chat };
}

/** openai (the gateway default) + deepseek have keys; ollama is a keyless local fallback. */
function setup(keys: Record<string, string> = { openai: 'sk-openai', deepseek: 'sk-deepseek' }) {
  const providers = {
    openai: stubProvider('openai', 'gpt-4o-mini'),
    deepseek: stubProvider('deepseek', 'deepseek-flash'),
    ollama: stubProvider('ollama', 'llama3.2'),
  };
  const registry = new InMemoryProviderRegistry();
  registry.register('mock', () => new MockAdapter());
  for (const [name, p] of Object.entries(providers)) registry.register(name, () => p.adapter);
  const resolve = vi.fn(async (p: string) => ({ apiKey: keys[p] }));
  const credentials: CredentialResolver = { resolve };
  return { registry, credentials, resolve, providers };
}

describe('pickAssistant — honours the caller’s provider allowlist', () => {
  it('prefers the gateway default when the caller may use anything', async () => {
    const { registry, credentials } = setup();
    expect((await pickAssistant(registry, credentials, 'openai'))?.provider).toBe('openai');
  });

  it('picks the best allowed provider, without reading credentials for the rest', async () => {
    const { registry, credentials, resolve } = setup();
    const assistant = await pickAssistant(registry, credentials, 'openai', ['mock', 'deepseek']);
    expect(assistant).toMatchObject({ provider: 'deepseek', model: 'deepseek-flash' });
    expect(resolve.mock.calls.map(([p]) => p)).toEqual(['deepseek']);
  });

  it('still falls back to an allowed local server', async () => {
    const { registry, credentials } = setup();
    expect((await pickAssistant(registry, credentials, 'openai', ['ollama']))?.provider).toBe(
      'ollama',
    );
  });

  it('returns null when nothing allowed can act as the assistant (mock never does)', async () => {
    const { registry, credentials } = setup();
    expect(await pickAssistant(registry, credentials, 'openai', ['mock'])).toBeNull();
    expect(await pickAssistant(registry, credentials, 'openai', [])).toBeNull();
  });
});

describe('ErrorExplainerService — allowlist', () => {
  const failure = { provider: 'openai', error: { type: 'provider_error', message: 'HTTP 500' } };

  it('explains via an allowed provider when the default one is not allowed', async () => {
    const { registry, credentials, providers } = setup();
    const explainer = new ErrorExplainerService(registry, credentials, 'openai', 1_000);
    const result = await explainer.explain(failure, ['deepseek']);
    expect(result.via.provider).toBe('deepseek');
    expect(providers.openai.chat).not.toHaveBeenCalled();
  });

  it('403s when the allowlist excludes every configured provider', async () => {
    const { registry, credentials, providers } = setup();
    const explainer = new ErrorExplainerService(registry, credentials, 'openai', 1_000);
    await expect(explainer.explain(failure, ['mock'])).rejects.toBeInstanceOf(ForbiddenError);
    expect(providers.openai.chat).not.toHaveBeenCalled();
    expect(providers.deepseek.chat).not.toHaveBeenCalled();
  });

  it('still reports "nothing configured" as a provider error, not a 403', async () => {
    // No keys anywhere and no local server registered: there is simply no assistant.
    const registry = new InMemoryProviderRegistry();
    registry.register('mock', () => new MockAdapter());
    registry.register('openai', () => stubProvider('openai', 'gpt-4o-mini').adapter);
    const explainer = new ErrorExplainerService(
      registry,
      { resolve: async () => ({}) },
      'openai',
      1_000,
    );
    await expect(explainer.explain(failure, ['mock'])).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('ComparisonService — the AI summary honours the allowlist', () => {
  const input = {
    messages: [{ role: 'user' as const, content: 'hello' }],
    targets: [
      { provider: 'mock', model: 'mock-1' },
      { provider: 'mock', model: 'mock-1' },
    ],
    samples: 1,
  };

  it('skips the summary when no allowed provider can write it', async () => {
    const { registry, credentials, providers } = setup();
    const result = await new ComparisonService(registry, credentials, 'openai', 1_000).compare(
      input,
      ['mock'],
    );
    expect(result.results.every((r) => r.ok)).toBe(true);
    expect(result.summary).toBeUndefined();
    expect(providers.openai.chat).not.toHaveBeenCalled();
    expect(providers.deepseek.chat).not.toHaveBeenCalled();
  });

  it('writes the summary with an allowed provider', async () => {
    const { registry, credentials, providers } = setup();
    const result = await new ComparisonService(registry, credentials, 'openai', 1_000).compare(
      input,
      ['mock', 'deepseek'],
    );
    expect(result.summaryVia?.provider).toBe('deepseek');
    expect(providers.openai.chat).not.toHaveBeenCalled();
  });
});
