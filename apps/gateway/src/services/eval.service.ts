/**
 * EvalService — benchmarks providers against a prompt suite and produces scorecards
 * (pass rate, avg latency, avg cost). Calls adapters directly (not the full pipeline) since a
 * benchmark shouldn't consume budget or cache. Can be run on demand or on a schedule.
 * See docs/15-development-plan.md (P6.3/P6.5).
 */
import {
  type Clock,
  type CredentialResolver,
  type EvalScorecard,
  type ProviderRegistry,
  type ScorecardRepository,
  systemClock,
} from '@promptshield/core';
import { newId } from '../utils/id';

export interface EvalTarget {
  provider: string;
  model: string;
}

interface EvalItem {
  prompt: string;
  expect: string;
}

/** Deterministic suite: the expected token is present in the prompt, so an echo-faithful
 * provider passes and a broken/unreachable one fails — a stable smoke benchmark. */
const DEFAULT_SUITE: EvalItem[] = [
  { prompt: 'Reply with exactly the word BANANA.', expect: 'BANANA' },
  { prompt: 'Echo this token verbatim: PROMPTSHIELD', expect: 'PROMPTSHIELD' },
  { prompt: 'Include the phrase HELLO WORLD in your answer.', expect: 'HELLO WORLD' },
];

export class EvalService {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly credentials: CredentialResolver,
    private readonly scorecards: ScorecardRepository,
    private readonly timeoutMs: number,
    private readonly clock: Clock = systemClock,
  ) {}

  async run(
    organizationId: string,
    targets: EvalTarget[],
    runId = newId('evalrun'),
  ): Promise<EvalScorecard[]> {
    const cards: EvalScorecard[] = [];
    for (const target of targets) {
      const credential = await this.credentials.resolve(target.provider);
      const adapter = this.registry.create(target.provider, credential);

      let pass = 0;
      let latencySum = 0;
      let costSum = 0;
      const n = DEFAULT_SUITE.length;

      for (const item of DEFAULT_SUITE) {
        try {
          const start = Date.now();
          const signal = AbortSignal.timeout(this.timeoutMs);
          const res = await adapter.chat(
            { provider: target.provider, model: target.model, messages: [{ role: 'user', content: item.prompt }] },
            { credential, signal, correlationId: 'eval' },
          );
          latencySum += Date.now() - start;
          costSum += adapter.estimateCost(res.usage, target.model).amountMicros;
          if (res.message.content.toUpperCase().includes(item.expect)) pass += 1;
        } catch {
          // unreachable/failed → scores 0 for this item
        }
      }

      const card: EvalScorecard = {
        id: newId('score'),
        runId,
        organizationId,
        provider: target.provider,
        model: target.model,
        promptsEvaluated: n,
        passRate: n ? pass / n : 0,
        avgScore: n ? pass / n : 0,
        avgLatencyMs: n ? Math.round(latencySum / n) : 0,
        avgCostMicros: n ? Math.round(costSum / n) : 0,
        createdAt: this.clock.now(),
      };
      await this.scorecards.insert(card);
      cards.push(card);
    }
    return cards;
  }
}
