/**
 * Exhaustive secret scanning via a Gitleaks sidecar (150+ rules — the long tail our built-in
 * regex doesn't cover). Async, opt-in, fail-open. Returns spans that flow into the same
 * redact/block pipeline. Swappable: any endpoint returning {findings:[{rule,start,end}]} works
 * (TruffleHog with a thin wrapper, detect-secrets, etc.).
 */
import type { Detection, SecurityCategory } from '@promptshield/core';
import { resolveSpan } from './pii-ner-detector';

export interface SecretsScanner {
  /** Scan one text for secrets. Never throws — returns [] on error/timeout. */
  scan(text: string, signal?: AbortSignal): Promise<Detection[]>;
}

interface Finding {
  rule?: string;
  start?: number;
  end?: number;
  match?: string; // the matched secret string — used to re-locate the span in UTF-16 space
}

/** Map a Gitleaks rule id to one of our categories (default: api_key). */
function ruleCategory(rule: string): SecurityCategory {
  const r = rule.toLowerCase();
  if (/private[-_ ]?key/.test(r)) return 'private_key';
  if (/(?:connection|database|db|dsn|uri|url|mongo|postgres|mysql|redis|amqp)/.test(r))
    return 'connection_string';
  return 'api_key';
}

export class HttpSecretsScanner implements SecretsScanner {
  constructor(
    private readonly url: string,
    private readonly apiKey: string | undefined,
    private readonly timeoutMs: number,
  ) {}

  async scan(text: string, signal?: AbortSignal): Promise<Detection[]> {
    if (!text.trim()) return [];
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({ text }),
        signal: signal ?? AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { findings?: Finding[] } | Finding[];
      const findings = Array.isArray(body) ? body : (body.findings ?? []);
      const sorted = [...findings].sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
      const out: Detection[] = [];
      let cursor = 0;
      for (const f of sorted) {
        const span = resolveSpan(text, f.match, f.start, f.end, cursor);
        if (!span) continue;
        cursor = span.end;
        out.push({
          category: ruleCategory(String(f.rule ?? '')),
          severity: 'high',
          start: span.start,
          end: span.end,
          confidence: 0.9,
        });
      }
      return out;
    } catch {
      return [];
    }
  }
}
