/**
 * SecurityService — runs the configured detectors over request text, aggregates findings,
 * decides an action per policy, and (for redact) masks the offending spans.
 * See docs/03-core-modules.md (Security) and docs/16-edge-cases.md §security.
 */
import type { ChatRole, Detection, DetectorRegistry, SecurityCategory } from '@promptshield/core';
import type { SecurityPolicy } from '@promptshield/core';
import type { InjectionClassifier } from './injection-classifier';
import type { PiiNerDetector } from './pii-ner-detector';
import type { SecretsScanner } from './secrets-scanner';
import { fuseSignals, type FusionThresholds, type RedactThreshold } from './security-fusion';
import type { ThresholdService } from './threshold.service';

export type SecurityDecision = 'allow' | 'log' | 'redact' | 'block';

export interface ScanResult {
  clean: boolean;
  decision: SecurityDecision;
  severity: 'low' | 'medium' | 'high';
  categories: Array<{ category: SecurityCategory; count: number }>;
  /** Present when decision === 'redact': the sanitized texts, index-aligned with input. */
  redactedTexts?: string[];
  /** A redacted, truncated sample of the offending text for the security feed: span-based
   * secrets/PII are masked, but injection phrases (which have no span) stay visible. */
  sample?: string;
  /** Fusion only: the top region's fused confidence + its category — the target for adaptive
   * feedback (an operator ✅/❌ on the resulting event nudges this category's threshold). */
  fusedScore?: number;
  topCategory?: SecurityCategory;
}

const SEVERITY_RANK = { low: 0, medium: 1, high: 2 } as const;

/** Injection-classifier input budget: the whole window, and the most any one turn may take. */
const CLASSIFIER_MAX_CHARS = 8000;
const CLASSIFIER_TURN_MAX_CHARS = 4000;
const TURN_SEPARATOR = '\n\n---\n\n';

/** Cap one turn, keeping its head and tail — an injection is often appended to a long benign text. */
function capTurn(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor((max - 3) / 2);
  return `${text.slice(0, half)}\n…\n${text.slice(-half)}`;
}

/**
 * Classification priority: what the user wrote first, then tool/RAG output (the indirect-injection
 * channel), then operator-authored system/assistant turns. Text without a role (embeddings input,
 * a model response) counts as user input.
 */
function classifierPriority(role: ChatRole | undefined): number {
  if (role === undefined || role === 'user') return 0;
  return role === 'tool' ? 1 : 2;
}

/**
 * What the injection classifier sees: every turn, ordered by priority (user → tool → system/assistant)
 * and latest first within a tier, each capped, filling an 8k-char window. A long system or RAG prompt
 * can't push the user's turn out of the window (the old system-first join + prefix slice did — a
 * bypass), while tool output still gets classified when there's room.
 */
export function classifierInput(
  texts: string[],
  roles?: ReadonlyArray<ChatRole | undefined>,
): string {
  return texts
    .map((text, index) => ({ text, priority: classifierPriority(roles?.[index]), index }))
    .filter((t) => t.text.trim())
    .sort((a, b) => a.priority - b.priority || b.index - a.index)
    .map((t) => capTurn(t.text, CLASSIFIER_TURN_MAX_CHARS))
    .join(TURN_SEPARATOR)
    .slice(0, CLASSIFIER_MAX_CHARS);
}

export class SecurityService {
  constructor(
    private readonly detectors: DetectorRegistry,
    private readonly injectionClassifier?: InjectionClassifier,
    private readonly piiNer?: PiiNerDetector,
    private readonly secretsScanner?: SecretsScanner,
    private readonly fusionThresholds: FusionThresholds = { redact: 0.5, block: 0.8 },
    /** Adaptive-threshold feedback loop (opt-in). Present + org supplied ⇒ per-(org,category)
     * learned redact thresholds replace the static default; absent ⇒ static thresholds. */
    private readonly thresholdService?: ThresholdService,
  ) {}

  /** True only when the adaptive loop is wired (SECURITY_FUSION_ADAPTIVE=true builds the service). */
  get adaptive(): boolean {
    return this.thresholdService !== undefined;
  }

  /**
   * Scan texts against the policy. `roles` (index-aligned with `texts`) tells the injection
   * classifier which turns are user-authored; omitted ⇒ every text is treated as user input.
   */
  async scan(
    texts: string[],
    policy: SecurityPolicy,
    organizationId?: string,
    roles?: ReadonlyArray<ChatRole | undefined>,
  ): Promise<ScanResult> {
    const enabled = new Set(policy.detectors);
    const activeDetectors = this.detectors
      .all()
      .filter((d) => enabled.size === 0 || enabled.has(d.category));

    const perText: Detection[][] = texts.map((t) => activeDetectors.flatMap((d) => d.detect(t)));

    // Opt-in async second passes — run CONCURRENTLY (independent sidecars) so total latency is the
    // max of the enabled passes, not their sum. Each fails open (returns nothing on error/timeout).
    //   • piiNer — multilingual free-form PII (names/addresses/orgs) the regex can't match
    //   • secretsScanner — Gitleaks long-tail secrets
    //   • injectionClassifier — model 2nd pass, only when the regex found no injection (else it's
    //     already blocking), one call over the user-authored turns (see classifierInput)
    const heuristicInjection = perText.flat().some((d) => d.category === 'prompt_injection');
    let injectionScore: number | undefined;
    const passes: Array<Promise<void>> = [];
    if (this.piiNer && policy.piiNer) {
      passes.push(
        ...texts.map(async (t, i) => {
          perText[i]!.push(...(await this.piiNer!.detect(t)));
        }),
      );
    }
    if (this.secretsScanner && policy.secretsScanner) {
      passes.push(
        ...texts.map(async (t, i) => {
          perText[i]!.push(...(await this.secretsScanner!.scan(t)));
        }),
      );
    }
    if (
      this.injectionClassifier &&
      policy.injectionLlm &&
      !heuristicInjection &&
      texts.length > 0
    ) {
      const input = classifierInput(texts, roles);
      if (input) {
        passes.push(
          this.injectionClassifier.classify(input).then((verdict) => {
            injectionScore = verdict.score; // kept for fusion
            // Non-fusion path keeps the flag-then-block behaviour; fusion consumes the score instead.
            if (!policy.fusion && verdict.injection)
              (perText[0] ??= []).push({
                category: 'prompt_injection',
                severity: 'high',
                start: 0,
                end: 0,
              });
          }),
        );
      }
    }
    if (passes.length) await Promise.all(passes);

    // ── Cross-layer fusion path (opt-in) — one calibrated risk per region, threshold decision ──
    if (policy.fusion) {
      // Adaptive: swap the static redact threshold for this org's learned per-category thresholds
      // (loaded once). Off, or no org ⇒ the static default for every category.
      let redactThreshold: RedactThreshold = this.fusionThresholds.redact;
      if (this.thresholdService && organizationId) {
        redactThreshold = await this.thresholdService.redactThresholdFor(
          organizationId,
          this.fusionThresholds.redact,
        );
      }
      return fuseSignals(
        texts,
        perText,
        heuristicInjection,
        injectionScore,
        policy.onViolation,
        this.fusionThresholds,
        redactThreshold,
      );
    }

    const all = perText.flat();

    if (all.length === 0) {
      return { clean: true, decision: 'allow', severity: 'low', categories: [] };
    }

    const counts = new Map<SecurityCategory, number>();
    let severity: keyof typeof SEVERITY_RANK = 'low';
    for (const d of all) {
      counts.set(d.category, (counts.get(d.category) ?? 0) + 1);
      if (SEVERITY_RANK[d.severity] > SEVERITY_RANK[severity]) severity = d.severity;
    }
    const categories = [...counts.entries()].map(([category, count]) => ({ category, count }));
    const hasInjection = counts.has('prompt_injection');

    let decision: SecurityDecision = policy.onViolation;
    // An injection attempt can't be safely redacted → escalate redact to block.
    if (decision === 'redact' && hasInjection) decision = 'block';

    let redactedTexts: string[] | undefined;
    if (decision === 'redact') {
      redactedTexts = texts.map((t, i) => redact(t, perText[i] ?? []));
    }

    // Always build a masked sample (secrets/PII redacted, injection visible) for the feed.
    const sample = texts
      .map((t, i) => redact(t, perText[i] ?? []))
      .join(' ⏎ ')
      .slice(0, 1000);

    return { clean: false, decision, severity, categories, redactedTexts, sample };
  }
}

/**
 * Mask span-based detections. Overlapping spans (e.g. an API key that also trips the entropy
 * detector) are merged first so redaction can't corrupt the text; replacements run right-to-left
 * so earlier offsets stay valid. Flag-only detections (injection) are skipped.
 */
function redact(text: string, detections: Detection[]): string {
  // Only mask medium/high-confidence spans. Low-confidence detectors (bare-numeric IDs with a
  // weak/absent checksum, phone, IP) are still reported as security events but must NOT mutate
  // the prompt — otherwise a random 9-digit order number would be silently corrupted.
  const spans = detections
    .filter((d) => d.end > d.start && d.severity !== 'low')
    .sort((a, b) => a.start - b.start || b.end - a.end);

  // Label priority when spans overlap: higher severity wins; on a tie the specific detector beats
  // the generic 'secret' catch-all (so an API key reads as api_key, not secret).
  const priority = (d: { category: string; severity: Detection['severity'] }) =>
    SEVERITY_RANK[d.severity] * 2 + (d.category === 'secret' ? 0 : 1);

  const merged: Array<{
    start: number;
    end: number;
    category: string;
    severity: Detection['severity'];
  }> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start < last.end) {
      if (s.end > last.end) last.end = s.end; // overlap → extend
      if (priority(s) > priority(last)) {
        last.category = s.category;
        last.severity = s.severity;
      }
    } else {
      merged.push({ start: s.start, end: s.end, category: s.category, severity: s.severity });
    }
  }

  let out = text;
  for (let i = merged.length - 1; i >= 0; i -= 1) {
    const d = merged[i]!;
    out = out.slice(0, d.start) + `[REDACTED:${d.category}]` + out.slice(d.end);
  }
  return out;
}
