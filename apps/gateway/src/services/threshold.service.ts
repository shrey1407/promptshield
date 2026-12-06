/**
 * ThresholdService — the adaptive-threshold feedback loop (opt-in; fusion only).
 *
 * Cross-layer fusion assigns each region ONE calibrated risk 0–1 and redacts when it clears a
 * threshold. A single global threshold can't be right for every tenant or category: one org's
 * 9-digit order numbers look like national IDs (over-redaction), another pastes real secrets that
 * a conservative threshold lets slip. This service learns a per-(organization, category) threshold
 * from operator feedback — the ✅ correct / ❌ false-positive buttons on the Security page.
 *
 * Update rule (bounded EMA nudge, one label at a time):
 *   • ❌ false positive at fused score s (we redacted something legitimate) → RAISE the threshold
 *     just past s so a like region no longer trips: t ← t + η·(s − t + margin).
 *   • ✅ true positive caught only barely (s just above t) → LOWER a touch to keep margin so similar
 *     real hits aren't missed: t ← t − η·(margin − (s − t)). A comfortable catch changes nothing.
 *
 * Safety rails so learning can't disable protection:
 *   • Per-category bounds. High-risk categories (secrets, financial, government IDs) get a low
 *     ceiling (`t_max = 0.55`) — the precision floor: even fully nudged they stay aggressive and
 *     can't be tuned to ignore an API key. Noisy/low-harm categories (names, IPs) may rise to 0.9
 *     to shed false positives.
 *   • Warmup: the learned value only overrides the static default after `warmup` labels, so one
 *     stray click can't swing behavior.
 */
import type {
  LearnedThreshold,
  Logger,
  SecurityCategory,
  SecurityFeedbackLabel,
  ThresholdRepository,
} from '@promptshield/core';

export type FeedbackLabel = SecurityFeedbackLabel;

/** Categories we must not learn to miss — the learned threshold is capped low so it stays sensitive. */
const HIGH_RISK: ReadonlySet<SecurityCategory> = new Set<SecurityCategory>([
  'api_key',
  'jwt',
  'password',
  'secret',
  'private_key',
  'connection_string',
  'credit_card',
  'iban',
  'bank_account',
  'cvv',
  'crypto_wallet',
  'aadhaar',
  'pan',
  'ssn',
  'national_id',
  'tax_id',
  'passport',
]);

const T_MIN = 0.2;
const T_MAX_HIGH_RISK = 0.55; // precision floor: high-risk categories stay aggressive
const T_MAX_DEFAULT = 0.9;
const MARGIN = 0.02;

const boundsFor = (category: SecurityCategory): { min: number; max: number } => ({
  min: T_MIN,
  max: HIGH_RISK.has(category) ? T_MAX_HIGH_RISK : T_MAX_DEFAULT,
});

const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));

export interface LearnedThresholdView {
  category: SecurityCategory;
  value: number;
  samples: number;
  /** True once `samples >= warmup`, i.e. the learned value is actually in force (else the default). */
  applied: boolean;
  /** Effective threshold right now (learned value if applied, else the static default). */
  effective: number;
}

export class ThresholdService {
  constructor(
    private readonly repo: ThresholdRepository,
    private readonly eta = 0.1,
    private readonly warmup = 5,
    private readonly logger?: Logger,
  ) {}

  /**
   * Build a per-category threshold lookup for one org's scan. Loads the learned map ONCE (fusion is
   * sync), returns a closure: learned value when past warmup, else the static default.
   */
  async redactThresholdFor(
    organizationId: string,
    staticDefault: number,
  ): Promise<(category: SecurityCategory) => number> {
    const learned = await this.repo.get(organizationId);
    return (category: SecurityCategory): number => {
      const l = learned[category];
      if (l && l.samples >= this.warmup) {
        const { min, max } = boundsFor(category);
        return clamp(l.value, min, max);
      }
      return staticDefault;
    };
  }

  /**
   * Apply one feedback label to the (org, category) threshold and persist the nudge. `score` is the
   * event's fused confidence. Returns the new learned state.
   */
  async recordFeedback(
    organizationId: string,
    category: SecurityCategory,
    score: number,
    label: FeedbackLabel,
    staticDefault: number,
  ): Promise<LearnedThreshold> {
    const map = await this.repo.get(organizationId);
    const prev = map[category];
    const cur = prev?.value ?? staticDefault;
    const samples = (prev?.samples ?? 0) + 1;
    const { min, max } = boundsFor(category);

    let next = cur;
    if (label === 'fp') {
      // We over-redacted at `score`. Raise the bar just past it (only if it actually cleared `cur`).
      if (score >= cur) next = cur + this.eta * (score - cur + MARGIN);
    } else {
      // Correct catch. If it barely cleared the bar, lower a touch to keep margin; else leave it.
      const slack = score - cur;
      if (slack >= 0 && slack < MARGIN) next = cur - this.eta * (MARGIN - slack);
    }
    next = clamp(next, min, max);

    const learned: LearnedThreshold = { value: next, samples };
    await this.repo.set(organizationId, category, learned);
    this.logger?.debug(
      { organizationId, category, label, score, from: cur, to: next, samples },
      'adaptive threshold nudged',
    );
    return learned;
  }

  /** Learned thresholds for display (Settings), effective value + whether it's in force yet. */
  async view(organizationId: string, staticDefault: number): Promise<LearnedThresholdView[]> {
    const map = await this.repo.get(organizationId);
    return (Object.entries(map) as Array<[SecurityCategory, LearnedThreshold]>)
      .map(([category, l]) => {
        const applied = l.samples >= this.warmup;
        const { min, max } = boundsFor(category);
        return {
          category,
          value: l.value,
          samples: l.samples,
          applied,
          effective: applied ? clamp(l.value, min, max) : staticDefault,
        };
      })
      .sort((a, b) => a.category.localeCompare(b.category));
  }

  /** Owner reset — revert a category to the static default. */
  async reset(organizationId: string, category: SecurityCategory): Promise<void> {
    await this.repo.clear(organizationId, category);
  }
}
