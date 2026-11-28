import type { ProviderRegistry } from '@promptshield/core';
import { AnthropicAdapter } from './anthropic/anthropic.adapter';
import { GeminiAdapter } from './gemini/gemini.adapter';
import { MockAdapter } from './mock/mock.adapter';
import { OpenAICompatibleAdapter } from './base/openai-compatible.adapter';
import { OPENAI_COMPATIBLE_PROVIDERS } from './catalog';

export { BaseAdapter, estimateTokens } from './base/base-adapter';
export { OpenAICompatibleAdapter } from './base/openai-compatible.adapter';
export { InMemoryProviderRegistry } from './registry';
export { MockAdapter } from './mock/mock.adapter';
export { GeminiAdapter } from './gemini/gemini.adapter';
export { AnthropicAdapter } from './anthropic/anthropic.adapter';
export { OPENAI_COMPATIBLE_PROVIDERS } from './catalog';

/**
 * Register the built-in providers. Ten in Phase 1: mock, anthropic, gemini, and the seven
 * OpenAI-compatible providers from the catalog. Plugins register the same way
 * (docs/12-plugin-system.md).
 */
export function registerBuiltInProviders(registry: ProviderRegistry): void {
  registry.register('mock', () => new MockAdapter());
  registry.register('anthropic', (config) => new AnthropicAdapter(config));
  registry.register('gemini', (config) => new GeminiAdapter(config));
  for (const def of OPENAI_COMPATIBLE_PROVIDERS) {
    registry.register(def.name, (runtime) => new OpenAICompatibleAdapter({ ...def, runtime }));
  }
}
