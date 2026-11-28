import {
  type ProviderAdapter,
  type ProviderFactory,
  type ProviderName,
  type ProviderRegistry,
  type ProviderRuntimeConfig,
  InvalidRequestError,
} from '@promptshield/core';

/**
 * Registry + factory for providers. Built-ins and plugins register a factory; the router
 * asks for an adapter instance by name. Instances are memoized per (name, baseUrl).
 */
export class InMemoryProviderRegistry implements ProviderRegistry {
  private readonly factories = new Map<ProviderName, ProviderFactory>();
  private readonly instances = new Map<string, ProviderAdapter>();

  register(name: ProviderName, factory: ProviderFactory): void {
    this.factories.set(name, factory);
  }

  has(name: ProviderName): boolean {
    return this.factories.has(name);
  }

  list(): ProviderName[] {
    return [...this.factories.keys()];
  }

  create(name: ProviderName, config: ProviderRuntimeConfig): ProviderAdapter {
    const cacheKey = `${name}:${config.baseUrl ?? ''}`;
    const existing = this.instances.get(cacheKey);
    if (existing) return existing;

    const factory = this.factories.get(name);
    if (!factory) {
      throw new InvalidRequestError(`unknown provider '${name}'`);
    }
    const adapter = factory(config);
    this.instances.set(cacheKey, adapter);
    return adapter;
  }
}
