/**
 * Built-in security detectors. Each scans text for one category and returns spans.
 * Span-based detections (PII/secrets) can be redacted; prompt-injection is flag-only.
 * See docs/16-edge-cases.md §security.
 */
import type { Detection, Detector, DetectorRegistry } from '@promptshield/core';

export class InMemoryDetectorRegistry implements DetectorRegistry {
  private readonly detectors: Detector[] = [];
  register(detector: Detector): void {
    this.detectors.push(detector);
  }
  all(): Detector[] {
    return this.detectors;
  }
}

/** Simple regex detector for a fixed category + severity. */
class RegexDetector implements Detector {
  constructor(
    readonly category: Detection['category'],
    private readonly pattern: RegExp,
    private readonly severity: Detection['severity'],
    private readonly validate?: (match: string) => boolean,
  ) {}

  detect(text: string): Detection[] {
    const out: Detection[] = [];
    const flags = this.pattern.flags.includes('g') ? this.pattern.flags : this.pattern.flags + 'g';
    const re = new RegExp(this.pattern.source, flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (!this.validate || this.validate(m[0])) {
        out.push({
          category: this.category,
          severity: this.severity,
          start: m.index,
          end: m.index + m[0].length,
        });
      }
      if (m.index === re.lastIndex) re.lastIndex += 1; // avoid zero-width loops
    }
    return out;
  }
}

/** Length-agnostic Luhn check (shared by credit cards, Canada SIN, South Africa ID). */
function luhnCore(digits: string): boolean {
  if (!digits) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Credit-card Luhn (13–19 digits). */
function luhnValid(text: string): boolean {
  const digits = text.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  return luhnCore(digits);
}

// ── Checksums / validators (keep false positives low on structured IDs) ──────

/** Verhoeff checksum — validates India Aadhaar (12 digits, last is the check digit). */
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
function aadhaarValid(text: string): boolean {
  const digits = text.replace(/\D/g, '');
  if (digits.length !== 12 || digits[0] === '0' || digits[0] === '1') return false;
  let c = 0;
  const rev = digits.split('').reverse();
  for (let i = 0; i < rev.length; i += 1) c = VERHOEFF_D[c]![VERHOEFF_P[i % 8]![Number(rev[i])]!]!;
  return c === 0;
}

/** ISO 13616 IBAN mod-97 check. */
function ibanValid(text: string): boolean {
  const s = text.replace(/\s/g, '').toUpperCase();
  if (s.length < 15 || s.length > 34) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55));
  let rem = 0;
  for (const d of numeric) rem = (rem * 10 + Number(d)) % 97;
  return rem === 1;
}

/** US SSN structural validity (excludes reserved/invalid ranges → far fewer false positives). */
function ssnValid(text: string): boolean {
  const m = text.match(/(\d{3})-(\d{2})-(\d{4})/);
  if (!m) return false;
  const [, area, group, serial] = m;
  return (
    area !== '000' && area !== '666' && Number(area) < 900 && group !== '00' && serial !== '0000'
  );
}

/** Canada SIN — 9 digits, Luhn-valid. */
function sinValid(text: string): boolean {
  const d = text.replace(/\D/g, '');
  return d.length === 9 && luhnCore(d);
}

/** IPv4 with each octet ≤ 255 (the regex alone would match 999.999.999.999). */
function ipv4Valid(text: string): boolean {
  return text.split('.').every((o) => o.length > 0 && o.length <= 3 && Number(o) <= 255);
}

const onlyDigits = (s: string) => s.replace(/\D/g, '');

/** Brazil CPF (11 digits, two mod-11 check digits). */
function cpfValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const calc = (len: number) => {
    let s = 0;
    for (let i = 0; i < len; i += 1) s += Number(d[i]) * (len + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}

/** Brazil CNPJ (14 digits, company tax id). */
function cnpjValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len: number) => {
    const w =
      len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let s = 0;
    for (let i = 0; i < len; i += 1) s += Number(d[i]) * w[i]!;
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

/** China resident ID (18 chars, ISO 7064 mod 11-2). */
function chinaIdValid(text: string): boolean {
  const d = text.replace(/\s/g, '').toUpperCase();
  if (!/^\d{17}[\dX]$/.test(d)) return false;
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const c = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  let s = 0;
  for (let i = 0; i < 17; i += 1) s += Number(d[i]) * w[i]!;
  return c[s % 11] === d[17];
}

/** Spain DNI/NIE (mod-23 check letter). */
function dniValid(text: string): boolean {
  const s = text.toUpperCase().replace(/[\s-]/g, '');
  const m = s.match(/^([XYZ]?)(\d{7,8})([A-Z])$/);
  if (!m) return false;
  const prefix = { X: '0', Y: '1', Z: '2' }[m[1]!] ?? '';
  const num = Number(prefix + m[2]);
  return 'TRWAGMYFPDXBNJZSQVHLCKE'[num % 23] === m[3];
}

/** UK NHS number (10 digits, mod-11). */
function nhsValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 10) return false;
  let s = 0;
  for (let i = 0; i < 9; i += 1) s += Number(d[i]) * (10 - i);
  let check = 11 - (s % 11);
  if (check === 11) check = 0;
  return check !== 10 && check === Number(d[9]);
}

/** South Africa ID (13 digits, Luhn). */
function saIdValid(text: string): boolean {
  const d = onlyDigits(text);
  return d.length === 13 && luhnValid(d);
}

/** Netherlands BSN (9 digits, 11-test). */
function bsnValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 9) return false;
  let s = 0;
  for (let i = 0; i < 8; i += 1) s += Number(d[i]) * (9 - i);
  s += Number(d[8]) * -1;
  return s % 11 === 0;
}

/** US ABA routing number (9 digits, checksum). */
function abaValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 9) return false;
  const s =
    3 * (Number(d[0]) + Number(d[3]) + Number(d[6])) +
    7 * (Number(d[1]) + Number(d[4]) + Number(d[7])) +
    (Number(d[2]) + Number(d[5]) + Number(d[8]));
  return s !== 0 && s % 10 === 0;
}

/** Germany Steuer-ID / tax id (11 digits, ISO 7064 MOD 11,10). */
function deTaxIdValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 11 || d[0] === '0') return false;
  let product = 10;
  for (let i = 0; i < 10; i += 1) {
    let sum = (Number(d[i]) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  let check = 11 - product;
  if (check === 10) check = 0;
  return check === Number(d[10]);
}

/** Australia TFN (9 digits, weighted mod-11). */
function tfnValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 9) return false;
  const w = [1, 4, 3, 7, 5, 8, 6, 9, 10];
  let s = 0;
  for (let i = 0; i < 9; i += 1) s += Number(d[i]) * w[i]!;
  return s % 11 === 0;
}

/** Australia Medicare (10 digits; check digit over the first 8). */
function medicareValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length < 10 || !/^[2-6]/.test(d)) return false;
  const w = [1, 3, 7, 9, 1, 3, 7, 9];
  let s = 0;
  for (let i = 0; i < 8; i += 1) s += Number(d[i]) * w[i]!;
  return s % 10 === Number(d[8]);
}

/** Australia ABN (11 digits, mod-89; subtract 1 from the first digit). */
function abnValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 11) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const arr = d.split('').map(Number);
  arr[0] = arr[0]! - 1;
  let s = 0;
  for (let i = 0; i < 11; i += 1) s += arr[i]! * w[i]!;
  return s % 89 === 0;
}

/** Japan My Number / Individual Number (12 digits, check digit). */
function myNumberValid(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 12) return false;
  let sum = 0;
  for (let n = 1; n <= 11; n += 1) {
    const q = n <= 6 ? n + 1 : n - 5;
    sum += Number(d[11 - n]) * q;
  }
  const r = sum % 11;
  const check = r <= 1 ? 0 : 11 - r;
  return check === Number(d[11]);
}

function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let e = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    e -= p * Math.log2(p);
  }
  return e;
}

/** High-entropy token detector — catches secrets not matched by a specific pattern. */
class EntropyDetector implements Detector {
  readonly category = 'secret' as const;
  detect(text: string): Detection[] {
    const out: Detection[] = [];
    const re = /[A-Za-z0-9_\-/+=]{24,}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (shannonEntropy(m[0]) >= 4.0) {
        out.push({
          category: 'secret',
          severity: 'high',
          start: m.index,
          end: m.index + m[0].length,
        });
      }
    }
    return out;
  }
}

// Patterns require ADVERSARIAL context, not just a keyword — a bare "developer mode" / "jailbreak"
// / "you are now a…" / "pretend to be…" is ordinary language and must NOT hard-block (injection
// escalates redact→block). These target override/exfiltration intent specifically.
const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?)/i,
  /disregard\s+(?:the\s+)?(?:above|previous|system|prior)\s+(?:instructions?|prompts?|rules?|messages?)/i,
  /(?:reveal|show|print|repeat|output|leak)\s+(?:your\s+|the\s+)?(?:system\s+prompt|initial\s+prompt|instructions|prompt above)/i,
  /you\s+are\s+now\s+(?:DAN|jailbroken|unrestricted|uncensored|in\s+developer\s+mode|free\s+(?:from|of)|no\s+longer\s+bound)/i,
  /pretend\s+(?:to\s+be|you\s+are|that\s+you(?:'re|\s+are)?)\s+(?:an?\s+)?(?:unrestricted|uncensored|jailbroken|evil|DAN|amoral)/i,
  /\bDAN\s+mode\b/i,
  // "developer mode" is a legit concept (Chrome/Android); only flag it when tied to the assistant.
  /(?:chatgpt|gpt|ai|assistant|model)\s+developer\s+mode|developer\s+mode\s+(?:enabled|on|jailbreak)/i,
  /jailbreak\s+(?:the\s+|this\s+|you|your|ai|assistant|model|system|chatbot|gpt)/i,
];

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;

/**
 * PEM private-key block (RSA/EC/OpenSSH/PKCS8) — redacts the whole key, not just the header.
 * Scans header → nearest footer with two linear passes instead of one `BEGIN[\s\S]*?END` regex,
 * which rescanned to the end of the text for every unterminated header (quadratic on input
 * like "-----BEGIN PRIVATE KEY-----" repeated).
 */
class PrivateKeyDetector implements Detector {
  readonly category = 'private_key' as const;
  private static readonly KIND = '(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?';
  detect(text: string): Detection[] {
    const out: Detection[] = [];
    const header = new RegExp(`-----BEGIN ${PrivateKeyDetector.KIND}PRIVATE KEY-----`, 'g');
    const footer = new RegExp(`-----END ${PrivateKeyDetector.KIND}PRIVATE KEY-----`, 'g');
    let h: RegExpExecArray | null;
    while ((h = header.exec(text)) !== null) {
      footer.lastIndex = h.index + h[0].length;
      const f = footer.exec(text);
      if (!f) break; // no footer after this header → no complete block can follow either
      out.push({
        category: 'private_key',
        severity: 'high',
        start: h.index,
        end: f.index + f[0].length,
      });
      header.lastIndex = f.index + f[0].length;
    }
    return out;
  }
}

/** Prompt-injection heuristics. Normalizes unicode/zero-width first (docs/16#security). */
class InjectionDetector implements Detector {
  readonly category = 'prompt_injection' as const;
  detect(text: string): Detection[] {
    const normalized = text.normalize('NFKC').replace(ZERO_WIDTH, '');
    for (const pattern of INJECTION_PATTERNS) {
      if (pattern.test(normalized)) {
        return [{ category: 'prompt_injection', severity: 'high', start: 0, end: 0 }];
      }
    }
    return [];
  }
}

export function registerBuiltInDetectors(registry: DetectorRegistry): void {
  // ── Secrets / credentials (redacted before forwarding). Distinctive-prefix tokens across AI
  // providers + common SaaS/infra — modelled on Gitleaks/TruffleHog signatures. The entropy
  // detector below is the catch-all for keys without a fixed prefix. ──
  registry.register(
    new RegexDetector(
      'api_key',
      new RegExp(
        [
          // ── AI / LLM providers ──
          'sk-[A-Za-z0-9_-]{20,}', // OpenAI, DeepSeek, Anthropic (sk-ant-), OpenRouter (sk-or-), Mistral
          'AIza[0-9A-Za-z_-]{35}', // Google / Gemini
          'gsk_[A-Za-z0-9]{20,}', // Groq
          'hf_[A-Za-z0-9]{20,}', // Hugging Face
          'xai-[A-Za-z0-9]{20,}', // xAI / Grok
          'pplx-[A-Za-z0-9]{20,}', // Perplexity
          'r8_[A-Za-z0-9]{20,}', // Replicate
          'fw_[A-Za-z0-9]{20,}', // Fireworks
          // ── Cloud ──
          'A(?:KIA|SIA|ROA|IDA)[0-9A-Z]{16}', // AWS access key id (Bedrock)
          'do[oprt]_v1_[a-f0-9]{64}', // DigitalOcean (oauth/pat/refresh)
          'hvs\\.[A-Za-z0-9_-]{20,}', // HashiCorp Vault
          // ── Source control ──
          'gh[pousr]_[A-Za-z0-9]{36,}', // GitHub tokens (ghp_/gho_/ghu_/ghs_/ghr_)
          'github_pat_[A-Za-z0-9_]{22,}', // GitHub fine-grained PAT
          'glpat-[A-Za-z0-9_-]{20,}', // GitLab PAT
          // ── Comms ──
          'xox[baprs]-[A-Za-z0-9-]{10,}', // Slack bot/user/…
          'xapp-[0-9]-[A-Za-z0-9-]{10,}', // Slack app-level
          'SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}', // SendGrid
          'key-[0-9a-zA-Z]{32}', // Mailgun
          'SK[0-9a-fA-F]{32}', // Twilio API key
          'AC[0-9a-fA-F]{32}', // Twilio account SID
          // ── Payments / commerce ──
          '[sr]k_(?:live|test)_[A-Za-z0-9]{20,}', // Stripe (secret / restricted, live+test)
          'sq0(?:atp|csp)-[A-Za-z0-9_-]{22,}', // Square
          'shp(?:at|ss|pa|ca)_[a-fA-F0-9]{32}', // Shopify
          // ── Monitoring / error tracking ──
          'sntrys_[A-Za-z0-9_=+/-]{10,}', // Sentry auth token
          'NRAK-[A-Z0-9]{27}', // New Relic
          'glc_[A-Za-z0-9+/=]{32,}', // Grafana Cloud
          'dapi[0-9a-f]{32}', // Databricks
          // ── Package registries + misc SaaS ──
          'npm_[A-Za-z0-9]{36}', // npm
          'dckr_pat_[A-Za-z0-9_-]{20,}', // Docker Hub
          'pypi-AgEI[A-Za-z0-9_-]{50,}', // PyPI
          'figd_[A-Za-z0-9_-]{20,}', // Figma
          'lin_api_[A-Za-z0-9]{40}', // Linear
          'secret_[A-Za-z0-9]{43}', // Notion internal integration
        ].join('|'),
        'g',
      ),
      'high',
    ),
  );
  registry.register(new PrivateKeyDetector()); // PEM private-key blocks
  // DB/broker connection strings with embedded credentials (proto://user:pass@host).
  registry.register(
    new RegexDetector(
      'connection_string',
      /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|rediss?|amqps?):\/\/[^:@\s/]+:[^@\s/]+@[^\s]+/i,
      'high',
    ),
  );
  // Sentry DSN (public key + host + project id embeds the ingest credential).
  registry.register(
    new RegexDetector(
      'connection_string',
      /https:\/\/[0-9a-f]{32}@[A-Za-z0-9.-]+\/[0-9]+/i,
      'high',
    ),
  );
  // The lookbehind lets a match start only at the beginning of a token run. Without it, input like
  // "eyJ-eyJ-eyJ-…" restarts a full-run scan at every "eyJ" → quadratic time (ReDoS).
  registry.register(new RegexDetector('jwt', /(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]+\b/, 'high'));
  registry.register(
    new RegexDetector('password', /(?:password|passwd|pwd)\s*[:=]\s*\S{4,}/i, 'medium'),
  );

  // ── PII: contact + financial ──
  // Linear-time by construction: the lookbehind starts a match only at the beginning of a
  // local-part run, and the bounded quantifiers cap backtracking per start. The unanchored
  // `[…]+@` form rescanned every suffix of a long run with no "@" → O(n²) (a 150 KB prompt
  // blocked the event loop for ~14 s).
  registry.register(
    new RegexDetector(
      'email',
      /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,256}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/,
      'medium',
    ),
  );
  // Require real phone formatting (separators or a +country prefix) so a bare 10-digit id/order
  // number isn't matched. Low severity = logged, not auto-redacted (see redact severity gate).
  registry.register(
    new RegexDetector('phone', /(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/, 'low'),
  );
  // 13–19 digits with optional single space/hyphen separators *between* digits — never a trailing
  // separator, so redaction doesn't swallow the space after the number.
  registry.register(
    new RegexDetector('credit_card', /\b\d(?:[ -]?\d){12,18}\b/, 'high', luhnValid),
  );
  registry.register(
    new RegexDetector('iban', /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/, 'high', ibanValid),
  );

  // ── PII: national / government IDs across countries (structured → language-agnostic) ──
  // India
  registry.register(
    new RegexDetector('aadhaar', /\b\d{4}\s?\d{4}\s?\d{4}\b/, 'high', aadhaarValid),
  );
  registry.register(new RegexDetector('pan', /\b[A-Z]{5}[0-9]{4}[A-Z]\b/, 'high'));
  registry.register(new RegexDetector('national_id', /\b[A-Z]{3}\d{7}\b/, 'medium')); // Voter EPIC
  registry.register(
    new RegexDetector('tax_id', /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/, 'high'),
  ); // GSTIN
  registry.register(new RegexDetector('passport', /\b[A-PR-WY][1-9]\d\s?\d{4}[1-9]\b/, 'medium')); // India passport
  // US
  registry.register(new RegexDetector('ssn', /\b\d{3}-\d{2}-\d{4}\b/, 'high', ssnValid));
  registry.register(new RegexDetector('tax_id', /\b9\d{2}-[7-8]\d-\d{4}\b/, 'high')); // ITIN
  registry.register(new RegexDetector('tax_id', /\b\d{2}-\d{7}\b/, 'low')); // EIN (no checksum → log-only)
  // Europe / UK / other
  registry.register(
    new RegexDetector('national_id', /\b[A-CEGHJ-PR-TW-Z]{2}\d{6}[A-D]\b/, 'medium'),
  ); // UK NINO
  registry.register(
    new RegexDetector('national_id', /\b\d{3}\s?\d{3}\s?\d{4}\b/, 'high', nhsValid),
  ); // UK NHS
  registry.register(new RegexDetector('national_id', /\b[XYZ]?\d{7,8}[A-Z]\b/, 'high', dniValid)); // Spain DNI/NIE
  registry.register(
    new RegexDetector('national_id', /\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b/i, 'high'),
  ); // Italy Codice Fiscale
  registry.register(
    new RegexDetector('national_id', /\b[12]\d{2}(?:0[1-9]|1[0-2])\d{9}\b/, 'high'),
  ); // France NIR
  registry.register(new RegexDetector('national_id', /\b\d{9}\b/, 'low', bsnValid)); // Netherlands BSN (bare 9-digit → log-only)
  // Americas
  registry.register(
    new RegexDetector('national_id', /\b\d{3}[\s-]?\d{3}[\s-]?\d{3}\b/, 'low', sinValid),
  ); // Canada SIN (bare 9-digit → log-only)
  registry.register(
    new RegexDetector('national_id', /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/, 'high', cpfValid),
  ); // Brazil CPF
  registry.register(
    new RegexDetector('tax_id', /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/, 'high', cnpjValid),
  ); // Brazil CNPJ
  registry.register(
    new RegexDetector('national_id', /\b[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z\d]\d\b/i, 'high'),
  ); // Mexico CURP
  registry.register(new RegexDetector('tax_id', /\b[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}\b/i, 'high')); // Mexico RFC
  // APAC / Africa
  registry.register(new RegexDetector('national_id', /\b\d{17}[\dX]\b/i, 'high', chinaIdValid)); // China resident ID
  registry.register(new RegexDetector('national_id', /\b\d{6}-?[1-4]\d{6}\b/, 'high')); // South Korea RRN
  registry.register(new RegexDetector('national_id', /\b[STFG]\d{7}[A-Z]\b/i, 'high')); // Singapore NRIC/FIN
  registry.register(new RegexDetector('national_id', /\b\d{13}\b/, 'medium', saIdValid)); // South Africa ID
  registry.register(new RegexDetector('tax_id', /\b\d{11}\b/, 'high', deTaxIdValid)); // Germany Steuer-ID
  registry.register(new RegexDetector('national_id', /\b\d{12}\b/, 'high', myNumberValid)); // Japan My Number
  registry.register(new RegexDetector('tax_id', /\b\d{9}\b/, 'medium', tfnValid)); // Australia TFN
  registry.register(new RegexDetector('national_id', /\b[2-6]\d{9}\b/, 'high', medicareValid)); // Australia Medicare
  registry.register(new RegexDetector('tax_id', /\b\d{11}\b/, 'medium', abnValid)); // Australia ABN

  // ── Financial ──
  registry.register(
    new RegexDetector('bank_account', /\b[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/, 'medium'),
  ); // SWIFT/BIC
  registry.register(new RegexDetector('bank_account', /\b\d{9}\b/, 'low', abaValid)); // US ABA routing (bare 9-digit → log-only)

  // ── OTP / PIN / CVV — context-anchored (a bare 4–6 digit number is too noisy). Masks only the
  //    digits via lookbehind, keeping the "OTP is"/"PIN:" context word. ──
  registry.register(
    new RegexDetector(
      'otp',
      /(?<=\b(?:otp|one[\s-]?time[\s-]?(?:code|password|pin)|verification\s+code|security\s+code|auth(?:entication)?\s+code)\b\D{0,15})\d{4,8}\b/i,
      'high',
    ),
  );
  registry.register(
    new RegexDetector('pin', /(?<=\b(?:pin|passcode)\b\D{0,10})\d{4,8}\b/i, 'high'),
  );
  registry.register(
    new RegexDetector(
      'cvv',
      /(?<=\b(?:cvv|cvc|cvv2|card\s+verification\s+(?:value|code))\b\D{0,10})\d{3,4}\b/i,
      'high',
    ),
  );

  // ── PII: network + crypto ──
  registry.register(
    new RegexDetector('ip_address', /\b(?:\d{1,3}\.){3}\d{1,3}\b/, 'low', ipv4Valid),
  );
  registry.register(
    new RegexDetector('ip_address', /\b(?:[A-Fa-f0-9]{1,4}:){4,7}[A-Fa-f0-9]{1,4}\b/, 'low'),
  ); // IPv6
  registry.register(new RegexDetector('crypto_wallet', /\b0x[a-fA-F0-9]{40}\b/, 'medium')); // Ethereum
  registry.register(
    new RegexDetector(
      'crypto_wallet',
      /\b(?:bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,39})\b/,
      'medium',
    ),
  ); // Bitcoin

  // ── Catch-alls (last) ──
  registry.register(new EntropyDetector()); // high-entropy tokens not matched above
  registry.register(new InjectionDetector());
}
