/**
 * File-backed credential resolver — a stand-in for a real secret manager (Vault/KMS) and the
 * shape Kubernetes uses (secrets mounted as files). Reads a JSON map
 *   { "openai": { "apiKey": "...", "baseUrl": "..." }, ... }
 * and re-reads it on a short TTL, so rotating the file rotates credentials without a restart.
 * Falls back to the env resolver for providers not in the file. See docs/16-edge-cases.md §secrets.
 */
import { readFile } from 'node:fs/promises';
import type { CredentialResolver, ProviderName, ProviderRuntimeConfig } from '@promptshield/core';

type SecretsFile = Record<string, { apiKey?: string; baseUrl?: string }>;

export class FileCredentialResolver implements CredentialResolver {
  private cache?: { data: SecretsFile; at: number };

  constructor(
    private readonly path: string,
    private readonly fallback: CredentialResolver,
    private readonly ttlMs = 5000,
  ) {}

  async resolve(provider: ProviderName): Promise<ProviderRuntimeConfig> {
    const data = await this.load();
    const entry = data[provider];
    if (entry && (entry.apiKey || entry.baseUrl)) {
      return { apiKey: entry.apiKey, baseUrl: entry.baseUrl };
    }
    return this.fallback.resolve(provider);
  }

  private async load(): Promise<SecretsFile> {
    if (this.cache && Date.now() - this.cache.at < this.ttlMs) return this.cache.data;
    try {
      const raw = await readFile(this.path, 'utf-8');
      const data = JSON.parse(raw) as SecretsFile;
      this.cache = { data, at: Date.now() };
      return data;
    } catch {
      // Missing/invalid file → behave as if empty (fall back to env).
      this.cache = { data: {}, at: Date.now() };
      return {};
    }
  }
}
