/**
 * Cross-layer signal fusion (opt-in, novel bit). Instead of each detection layer deciding
 * independently, fuse their confidences into ONE calibrated risk per region and decide by
 * threshold. Two effects vs the default per-layer path:
 *   • fewer FALSE POSITIVES — a single weak signal (a bare number tripping one weak checksum) stays
 *     below the redact threshold and is left alone;
 *   • fewer FALSE NEGATIVES — several weak signals agreeing on the same span combine (noisy-OR) and
 *     cross the threshold, so overlapping regex + NER + secrets hits reinforce each other.
 *
 * Confidence source: model layers (classifier/NER) report their own `confidence`; regex layers
 * derive it from `severity`. Injection (a flag, not a span) fuses the regex prior with the
 * classifier score and blocks past the block threshold.
 */
import type { Detection, SecurityCategory } from '@promptshield/core';
import type { ScanResult, SecurityDecision } from './security.service';

export interface FusionThresholds {
  /** Fused confidence at/above which a region is redacted (or blocked per onViolation). */
  redact: number;
  /** Fused injection risk at/above which the request is blocked. */
  block: number;
}

/**
 * Per-category redact threshold. A plain number applies to every category (static default), or a
 * function returns a learned threshold per category — the seam the adaptive feedback loop plugs
 * into (see services/threshold.service.ts). Block threshold stays global.
 */
export type RedactThreshold = number | ((category: SecurityCategory) => number);
const redactFor = (t: RedactThreshold, category: SecurityCategory): number =>
  typeof t === 'function' ? t(category) : t;

/** Base confidence for a regex detection that carries no model score. */
const SEVERITY_CONFIDENCE: Record<Detection['severity'], number> = {
  low: 0.3,
  medium: 0.55,
  high: 0.85,
};

const confidenceOf = (d: Detection): number => d.confidence ?? SEVERITY_CONFIDENCE[d.severity];

/** Combine independent probabilities: P(any) = 1 − Π(1 − pᵢ). */
const noisyOr = (...ps: number[]): number =>
  1 - ps.reduce((acc, p) => acc * (1 - Math.max(0, Math.min(1, p))), 1);

interface Region {
  start: number;
  end: number;
  category: SecurityCategory;
  fused: number; // noisy-OR of contributing confidences
  best: number; // highest single contributor (drives the label)
}

/** Merge overlapping spans within one text into regions, fusing confidences via noisy-OR. */
function fuseRegions(detections: Detection[]): Region[] {
  const spans = detections
    .filter((d) => d.end > d.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const regions: Region[] = [];
  for (const d of spans) {
    const c = confidenceOf(d);
    const last = regions[regions.length - 1];
    if (last && d.start < last.end) {
      if (d.end > last.end) last.end = d.end;
      last.fused = noisyOr(last.fused, c);
      if (c > last.best) {
        last.best = c;
        last.category = d.category; // most-confident contributor wins the label
      }
    } else {
      regions.push({ start: d.start, end: d.end, category: d.category, fused: c, best: c });
    }
  }
  return regions;
}

/**
 * Fuse all signals into a ScanResult. `injectionScore` is the classifier's probability (if it ran);
 * `hasRegexInjection` is the regex heuristic hit. Span detections come from regex + NER + secrets.
 */
export function fuseSignals(
  texts: string[],
  perText: Detection[][],
  hasRegexInjection: boolean,
  injectionScore: number | undefined,
  onViolation: SecurityDecision,
  thresholds: FusionThresholds,
  /** Per-category redact threshold. Omitted ⇒ the static `thresholds.redact` for every category. */
  redactThreshold: RedactThreshold = thresholds.redact,
): ScanResult {
  const counts = new Map<SecurityCategory, number>();
  const redactedTexts: string[] = [];
  let maxFused = 0;
  let topCategory: SecurityCategory | undefined;

  for (let i = 0; i < texts.length; i += 1) {
    const regions = fuseRegions(perText[i] ?? []).filter(
      (r) => r.fused >= redactFor(redactThreshold, r.category),
    );
    let out = texts[i]!;
    // Replace right-to-left so earlier offsets stay valid.
    for (const r of [...regions].sort((a, b) => b.start - a.start)) {
      out = out.slice(0, r.start) + `[REDACTED:${r.category}]` + out.slice(r.end);
    }
    for (const r of regions) {
      counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
      if (r.fused > maxFused) {
        maxFused = r.fused;
        topCategory = r.category; // the label target for adaptive feedback
      }
    }
    redactedTexts.push(out);
  }

  // Injection: the (now high-precision) regex prior fused with the classifier probability. Prior
  // is at the block threshold so a regex hit still blocks; a weak classifier-only signal does not.
  const injectionFused = noisyOr(hasRegexInjection ? 0.8 : 0, injectionScore ?? 0);
  const blocked = injectionFused >= thresholds.block;
  if (blocked) {
    counts.set('prompt_injection', (counts.get('prompt_injection') ?? 0) + 1);
    // A block is the most salient event; its risk drives the feedback target.
    if (injectionFused >= maxFused) {
      maxFused = injectionFused;
      topCategory = 'prompt_injection';
    }
  }

  const anyRedacted = redactedTexts.some((t, i) => t !== texts[i]);
  if (!blocked && !anyRedacted) {
    // Nothing crossed threshold — the false-positive-reducing win: weak lone signals don't act.
    return { clean: true, decision: 'allow', severity: 'low', categories: [] };
  }

  // Same action semantics as the non-fusion path: `log` records and never blocks (an injection
  // included); otherwise an injection past the block threshold blocks, and anything else follows
  // the policy action.
  const decision: SecurityDecision =
    onViolation === 'log' ? 'log' : blocked ? 'block' : onViolation;
  const severity = blocked || maxFused >= 0.8 ? 'high' : maxFused >= 0.55 ? 'medium' : 'low';
  const categories = [...counts.entries()].map(([category, count]) => ({ category, count }));
  const sample = redactedTexts.join(' ⏎ ').slice(0, 1000);

  return {
    clean: false,
    decision,
    severity,
    categories,
    redactedTexts: decision === 'redact' ? redactedTexts : undefined,
    sample,
    fusedScore: maxFused,
    topCategory,
  };
}
