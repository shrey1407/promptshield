/**
 * ComparisonService — runs the SAME prompt across several (provider, model) targets and returns an
 * apples-to-apples comparison for decision-making: latency (avg/min/max/p50 over N samples), cost
 * per call, token usage, throughput, and the actual output of each. Optionally adds an LLM-generated
 * summary + recommendation.
 *
 * Accuracy choices:
 *  - Calls provider adapters DIRECTLY (no cache, budget, or metering) — a cached 2nd sample would
 *    read as ~0ms and ruin the latency measurement, and this shouldn't pollute real usage/analytics.
 *  - Runs each target `samples` times (default 3) and reports avg + min (≈ warm) + max + p50, so a
 *    single cold/noisy request can't skew the verdict.
 *  - Sends identical messages + params (temperature 0 by default) to every target — a fair contest.
 *  - Cost is computed from real token usage × the model's pricing (deterministic), not estimated.
 *  - Targets run concurrently (different providers, no contention); a target's samples run
 *    sequentially so its own requests don't compete for the same connection.
 *
 * Note: these are REAL provider calls and do cost money (N samples × targets). Callers should keep
 * `samples` and the target count modest; the controller caps both.
 */
import {
  type ChatMessage,
  type Clock,
  type CredentialResolver,
  type NormalizedChatRequest,
  type ProviderRegistry,
  type TokenUsage,
  systemClock,
} from '@promptshield/core';
import { pickAssistant } from './assistant';

export interface CompareTarget {
  provider: string;
  model: string;
  /** Known per-1K-token pricing (e.g. from live discovery) — used for exact cost when the model
   * isn't in the provider's static catalog. Falls back to the adapter's estimate when absent. */
  pricing?: { inputPer1kMicros: number; outputPer1kMicros: number; currency: string };
}

export interface CompareInput {
  messages: ChatMessage[];
  targets: CompareTarget[];
  samples?: number;
  params?: { temperature?: number; maxTokens?: number };
  summarize?: boolean;
}

export interface CandidateResult {
  provider: string;
  model: string;
  ok: boolean;
  /** How many of the requested samples actually completed. */
  samples: number;
  latency: { avgMs: number; minMs: number; maxMs: number; p50Ms: number };
  cost: { avgMicros: number; currency: string };
  tokens: { prompt: number; completion: number; total: number; estimated: boolean };
  /** Completion tokens per second, from avg latency (0 when unavailable). */
  tokensPerSec: number;
  /** The first sample's output, for side-by-side quality judgment. */
  output: string;
  error?: string;
}

export interface CompareResult {
  results: CandidateResult[];
  winners: { cheapest?: string; fastest?: string }; // "provider/model"
  summary?: string;
  summaryVia?: { provider: string; model: string };
  meta: { samples: number; temperature: number };
}

const ref = (t: CompareTarget) => `${t.provider}/${t.model}`;

function stats(nums: number[]): { avgMs: number; minMs: number; maxMs: number; p50Ms: number } {
  if (nums.length === 0) return { avgMs: 0, minMs: 0, maxMs: 0, p50Ms: 0 };
  const sorted = [...nums].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mid = Math.floor(sorted.length / 2);
  const p50 = sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
  return {
    avgMs: Math.round(sum / sorted.length),
    minMs: sorted[0]!,
    maxMs: sorted[sorted.length - 1]!,
    p50Ms: p50,
  };
}

export class ComparisonService {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly credentials: CredentialResolver,
    private readonly defaultProvider: string,
    private readonly timeoutMs: number,
    private readonly defaultMaxTokens = 0,
    private readonly clock: Clock = systemClock,
  ) {}

  /** `allowedProviders` is the caller's key allowlist (null = any); the AI summary honours it. */
  async compare(
    input: CompareInput,
    allowedProviders: readonly string[] | null = null,
  ): Promise<CompareResult> {
    const samples = Math.max(1, Math.min(5, input.samples ?? 3));
    const temperature = input.params?.temperature ?? 0;
    // Cap output like the main chat path so providers don't reserve their full max output.
    const maxTokens =
      input.params?.maxTokens ?? (this.defaultMaxTokens > 0 ? this.defaultMaxTokens : undefined);

    const results = await Promise.all(
      input.targets.map((t) => this.benchOne(t, input.messages, samples, temperature, maxTokens)),
    );

    const ok = results.filter((r) => r.ok);
    const cheapest = ok.slice().sort((a, b) => a.cost.avgMicros - b.cost.avgMicros)[0];
    const fastest = ok.slice().sort((a, b) => a.latency.avgMs - b.latency.avgMs)[0];

    let summary: string | undefined;
    let summaryVia: { provider: string; model: string } | undefined;
    if (input.summarize !== false && ok.length >= 2) {
      const s = await this.summarize(results, allowedProviders).catch(() => undefined);
      if (s) {
        summary = s.text;
        summaryVia = s.via;
      }
    }

    return {
      results,
      winners: {
        cheapest: cheapest ? ref(cheapest) : undefined,
        fastest: fastest ? ref(fastest) : undefined,
      },
      summary,
      summaryVia,
      meta: { samples, temperature },
    };
  }

  private async benchOne(
    target: CompareTarget,
    messages: ChatMessage[],
    samples: number,
    temperature: number,
    maxTokens: number | undefined,
  ): Promise<CandidateResult> {
    const base: CandidateResult = {
      provider: target.provider,
      model: target.model,
      ok: false,
      samples: 0,
      latency: { avgMs: 0, minMs: 0, maxMs: 0, p50Ms: 0 },
      cost: { avgMicros: 0, currency: 'USD' },
      tokens: { prompt: 0, completion: 0, total: 0, estimated: false },
      tokensPerSec: 0,
      output: '',
    };

    let adapter;
    let credential;
    try {
      credential = await this.credentials.resolve(target.provider);
      adapter = this.registry.create(target.provider, credential);
    } catch (err) {
      return { ...base, error: `provider unavailable: ${(err as Error).message}` };
    }

    const req: NormalizedChatRequest = {
      provider: target.provider,
      model: target.model,
      messages,
      params: { temperature, maxTokens },
    };

    // Prefer the caller-supplied (live-discovered) pricing so cost is exact even for models absent
    // from the provider's static catalog; otherwise use the adapter's estimate.
    const priceOf = (u: TokenUsage): { micros: number; currency: string } => {
      if (target.pricing) {
        const input = Math.round((u.promptTokens / 1000) * target.pricing.inputPer1kMicros);
        const output = Math.round((u.completionTokens / 1000) * target.pricing.outputPer1kMicros);
        return { micros: input + output, currency: target.pricing.currency };
      }
      const c = adapter.estimateCost(u, target.model);
      return { micros: c.amountMicros, currency: c.currency };
    };

    const latencies: number[] = [];
    const costs: number[] = [];
    let usage: TokenUsage | undefined;
    let currency = target.pricing?.currency ?? 'USD';
    let output = '';
    let firstError: string | undefined;

    for (let i = 0; i < samples; i += 1) {
      try {
        const start = this.clock.now().getTime();
        const res = await adapter.chat(req, {
          credential,
          signal: AbortSignal.timeout(this.timeoutMs),
          correlationId: 'compare',
        });
        latencies.push(this.clock.now().getTime() - start);
        const priced = priceOf(res.usage);
        costs.push(priced.micros);
        currency = priced.currency;
        usage = res.usage;
        if (i === 0) output = res.message.content;
      } catch (err) {
        if (firstError === undefined) firstError = (err as Error).message;
      }
    }

    if (latencies.length === 0) return { ...base, error: firstError ?? 'all samples failed' };

    const latency = stats(latencies);
    const avgCost = costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) / costs.length) : 0;
    const tokensPerSec =
      latency.avgMs > 0 && usage ? Math.round((usage.completionTokens / latency.avgMs) * 1000) : 0;

    return {
      provider: target.provider,
      model: target.model,
      ok: true,
      samples: latencies.length,
      latency,
      cost: { avgMicros: avgCost, currency },
      tokens: {
        prompt: usage?.promptTokens ?? 0,
        completion: usage?.completionTokens ?? 0,
        total: usage?.totalTokens ?? 0,
        estimated: usage?.estimated ?? false,
      },
      tokensPerSec,
      output,
      error: firstError, // partial failures still surface (some samples errored)
    };
  }

  private async summarize(
    results: CandidateResult[],
    allowedProviders: readonly string[] | null,
  ): Promise<{ text: string; via: { provider: string; model: string } } | undefined> {
    const assistant = await pickAssistant(
      this.registry,
      this.credentials,
      this.defaultProvider,
      allowedProviders,
    );
    if (!assistant) return undefined; // nothing configured, or nothing this key may use: no summary
    const adapter = this.registry.create(assistant.provider, assistant.credential);

    const table = results
      .map((r) =>
        r.ok
          ? `- ${r.provider}/${r.model}: avg latency ${r.latency.avgMs}ms (min ${r.latency.minMs}, p50 ${r.latency.p50Ms}), cost ${(r.cost.avgMicros / 1_000_000).toFixed(6)} USD/call, ${r.tokens.total} tokens, ${r.tokensPerSec} tok/s. Output: "${r.output.slice(0, 220).replace(/\s+/g, ' ')}"`
          : `- ${r.provider}/${r.model}: FAILED (${r.error ?? 'error'})`,
      )
      .join('\n');

    const res = await adapter.chat(
      {
        provider: assistant.provider,
        model: assistant.model,
        messages: [
          {
            role: 'system',
            content:
              'You are an ML platform engineer helping a developer choose between LLM providers. Given benchmark results for the same prompt across providers, give a concise, decision-oriented comparison. Cover: which is cheapest, which is fastest, and any notable quality differences visible in the outputs. End with a one-line recommendation for a cost-sensitive use case and one for a latency-sensitive use case. Be specific with the numbers. 4-7 sentences, no preamble, no markdown headings. These are measured latencies/costs — treat quality judgments from the short outputs as tentative.',
          },
          {
            role: 'user',
            content: `Benchmark results (same prompt, ${results[0]?.samples ?? 1}+ samples each):\n${table}`,
          },
        ],
        params: { temperature: 0, maxTokens: 500 },
      },
      {
        credential: assistant.credential,
        signal: AbortSignal.timeout(this.timeoutMs),
        correlationId: 'compare-summary',
      },
    );

    return {
      text: res.message.content.trim(),
      via: { provider: assistant.provider, model: assistant.model },
    };
  }
}
