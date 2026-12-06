/**
 * Multilingual free-form PII detection via a NER model (names, addresses, orgs across languages —
 * Chinese, Hindi, Spanish, French, Portuguese, …). Regex can't do this; a NER model can. Calls a
 * sidecar (docker/pii-guard, GLiNER multilingual PII) that returns entity spans; those flow into
 * the same redact/block pipeline as the regex detectors. Async + fail-open (never throws): the
 * regex/checksum detectors still cover structured IDs + secrets if the model is down.
 *
 * Swappable behind this interface — a Presidio server or any span-returning PII endpoint works.
 */
import type { Detection, SecurityCategory } from '@promptshield/core';

export interface PiiNerDetector {
  /** Detect free-form PII spans in one text. Never throws — returns [] on error/timeout. */
  detect(text: string, signal?: AbortSignal): Promise<Detection[]>;
}

/**
 * Entity labels the sidecar is asked to find → our categories. Unknown labels are dropped.
 * Names are the most common free-form PII, so `person` is redacted like addresses. Tune noisy
 * categories with SECURITY_PII_NER_THRESHOLD or the adaptive per-category thresholds.
 */
const LABEL_TO_CATEGORY: Record<string, SecurityCategory> = {
  person: 'person',
  name: 'person',
  address: 'location',
  'full address': 'location',
  location: 'location',
  gpe: 'location',
  organization: 'organization',
  org: 'organization',
  company: 'organization',
};

interface NerEntity {
  label?: string;
  start?: number;
  end?: number;
  score?: number;
  text?: string; // the matched substring — used to re-locate the span in UTF-16 space
}

/**
 * Turn a sidecar finding into a UTF-16 span. Sidecars report offsets in their own base (Python
 * code points, Go bytes) which don't match JS UTF-16 for non-ASCII text — so prefer re-locating
 * the matched substring in the original text; fall back to the raw offsets only if they're sane.
 */
export function resolveSpan(
  text: string,
  match: string | undefined,
  rawStart: number | undefined,
  rawEnd: number | undefined,
  cursor: number,
): { start: number; end: number } | null {
  if (typeof match === 'string' && match.length > 0) {
    const idx = text.indexOf(match, cursor);
    if (idx >= 0) return { start: idx, end: idx + match.length };
    const idx0 = text.indexOf(match);
    if (idx0 >= 0) return { start: idx0, end: idx0 + match.length };
  }
  if (
    typeof rawStart === 'number' &&
    typeof rawEnd === 'number' &&
    rawEnd > rawStart &&
    rawEnd <= text.length
  ) {
    return { start: rawStart, end: rawEnd };
  }
  return null;
}

export class HttpPiiNerDetector implements PiiNerDetector {
  constructor(
    private readonly url: string,
    private readonly apiKey: string | undefined,
    private readonly threshold: number,
    private readonly timeoutMs: number,
  ) {}

  async detect(text: string, signal?: AbortSignal): Promise<Detection[]> {
    if (!text.trim()) return [];
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({ text, threshold: this.threshold }),
        signal: signal ?? AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { entities?: NerEntity[] } | NerEntity[];
      const entities = Array.isArray(body) ? body : (body.entities ?? []);
      // Sort by reported start so re-location via indexOf handles repeated substrings in order.
      const sorted = [...entities].sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
      const out: Detection[] = [];
      let cursor = 0;
      for (const e of sorted) {
        const category = LABEL_TO_CATEGORY[String(e.label ?? '').toLowerCase()];
        if (!category) continue;
        if ((e.score ?? 1) < this.threshold) continue;
        const span = resolveSpan(text, e.text, e.start, e.end, cursor);
        if (!span) continue;
        cursor = span.end;
        out.push({
          category,
          severity: 'medium',
          start: span.start,
          end: span.end,
          confidence: e.score ?? 0.6,
        });
      }
      return out;
    } catch {
      return [];
    }
  }
}
