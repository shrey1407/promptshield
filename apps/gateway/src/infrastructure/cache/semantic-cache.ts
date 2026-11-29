/**
 * Semantic cache — serves a cached response when a new prompt is embedding-similar to a
 * previous one (cosine ≥ threshold). This in-memory implementation uses a dependency-free
 * local embedding (hashed char-trigrams) and a per-scope vector list; production swaps in a
 * real embeddings model + vector DB behind the same SemanticCache port. Conservative by
 * design: high threshold, deterministic-only, opt-in. Callers make the scope key carry every
 * exact-match dimension (model, params, system prompt — see services/cache-key.ts), so lookups
 * only ever compare like with like. See docs/16-edge-cases.md §cache.
 */
import type { SemanticCache } from '@promptshield/core';

const DIM = 256;
const MAX_PER_SCOPE = 500;
/** Scopes are fine-grained (one per model/params/context), so bound them too: LRU-evict past this. */
const MAX_SCOPES = 2_000;

/** Deterministic local embedding: hashed char-trigram bag, L2-normalized. */
export function localEmbed(text: string): number[] {
  const vec = new Array<number>(DIM).fill(0);
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  for (let i = 0; i + 3 <= t.length; i += 1) {
    const gram = t.slice(i, i + 3);
    let h = 2166136261;
    for (let j = 0; j < gram.length; j += 1) {
      h ^= gram.charCodeAt(j);
      h = Math.imul(h, 16777619);
    }
    vec[(h >>> 0) % DIM] += 1;
  }
  let norm = 0;
  for (const x of vec) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return vec.map((x) => x / norm);
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i]! * b[i]!;
  return s; // vectors are L2-normalized ⇒ dot product = cosine similarity
}

interface Entry {
  vec: number[];
  value: string;
  expiresAt: number;
}

export class InMemorySemanticCache implements SemanticCache {
  /** Insertion-ordered: the first key is the least recently written scope. */
  private readonly byScope = new Map<string, Entry[]>();

  constructor(
    private readonly embed: (text: string) => number[] = localEmbed,
    private readonly maxScopes = MAX_SCOPES,
  ) {}

  async lookup(scopeKey: string, text: string, threshold: number): Promise<string | null> {
    const list = this.byScope.get(scopeKey);
    if (!list) return null;
    const now = Date.now();
    const query = this.embed(text);
    let best: Entry | null = null;
    let bestSim = threshold;
    for (const entry of list) {
      if (entry.expiresAt < now) continue;
      const sim = dot(query, entry.vec);
      if (sim >= bestSim) {
        bestSim = sim;
        best = entry;
      }
    }
    return best ? best.value : null;
  }

  async store(scopeKey: string, text: string, value: string, ttlSeconds: number): Promise<void> {
    const now = Date.now();
    const list = (this.byScope.get(scopeKey) ?? []).filter((e) => e.expiresAt >= now);
    list.push({ vec: this.embed(text), value, expiresAt: now + ttlSeconds * 1000 });
    if (list.length > MAX_PER_SCOPE) list.shift();
    this.byScope.delete(scopeKey); // re-insert so this scope becomes the most recent
    this.byScope.set(scopeKey, list);
    if (this.byScope.size > this.maxScopes) {
      this.byScope.delete(this.byScope.keys().next().value!);
    }
  }
}
