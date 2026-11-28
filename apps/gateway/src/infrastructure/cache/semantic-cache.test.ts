import { describe, expect, it } from 'vitest';
import { InMemorySemanticCache, localEmbed } from './semantic-cache';

describe('InMemorySemanticCache', () => {
  it('returns a hit for a near-identical prompt above threshold', async () => {
    const cache = new InMemorySemanticCache();
    await cache.store('scope', 'what is the capital of France', 'PARIS', 60);
    const hit = await cache.lookup('scope', 'what is the capital of France?', 0.85);
    expect(hit).toBe('PARIS');
  });

  it('returns null for an unrelated prompt', async () => {
    const cache = new InMemorySemanticCache();
    await cache.store('scope', 'what is the capital of France', 'PARIS', 60);
    const miss = await cache.lookup('scope', 'how do I bake sourdough bread at home', 0.85);
    expect(miss).toBeNull();
  });

  it('scopes entries (no cross-scope leakage)', async () => {
    const cache = new InMemorySemanticCache();
    await cache.store('scope-a', 'hello world', 'A', 60);
    expect(await cache.lookup('scope-b', 'hello world', 0.5)).toBeNull();
  });

  it('produces L2-normalized embeddings', () => {
    const v = localEmbed('the quick brown fox');
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 5);
  });
});
