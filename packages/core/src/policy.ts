/**
 * Policy types. The effective policy for a request is resolved org <- project (<- key,
 * later) and drives rate limiting and caching. See docs/08-middleware-pipeline.md and
 * docs/15-development-plan.md (P1.7).
 */
export interface RateLimitPolicy {
  requestsPerMin: number;
}

export type CacheScope = 'global' | 'org' | 'project';

export interface CachePolicy {
  enabled: boolean;
  ttlSeconds: number;
  scope: CacheScope;
  /** Semantic (embedding-similarity) cache — opt-in; only used on exact-cache miss. */
  semantic: boolean;
  /** Cosine-similarity threshold for a semantic hit (0–1). High to stay conservative. */
  semanticThreshold: number;
}

export type SecurityViolationAction = 'log' | 'redact' | 'block';

export interface SecurityPolicy {
  enabled: boolean;
  onViolation: SecurityViolationAction;
  /** Categories to scan for; empty = all built-in detectors. */
  detectors: string[];
  scanResponses: boolean;
  /** Run the LLM-as-judge injection second pass (when a classifier is wired). Env sets the
   * default; an org overlay can toggle it at runtime. */
  injectionLlm: boolean;
  /** Run the multilingual NER PII second pass (when a detector is wired). Env sets the default;
   * an org overlay can toggle it at runtime. */
  piiNer: boolean;
  /** Run the exhaustive secret scanner (Gitleaks sidecar) when wired. Env default; org-overridable. */
  secretsScanner: boolean;
  /** Cross-layer signal fusion: combine regex + NER + secrets + injection confidences into one
   * calibrated per-region risk score and decide by threshold (vs independent per-layer decisions).
   * Env default; org-overridable. */
  fusion: boolean;
}

/** Fully-resolved policy handed to the pipeline (no optionals). */
export interface EffectivePolicy {
  rateLimit: RateLimitPolicy;
  cache: CachePolicy;
  security: SecurityPolicy;
}

/** Stored, partial policy overlay for an org or project. */
export interface Policy {
  id: string;
  organizationId: string;
  projectId?: string | null;
  name: string;
  rateLimit?: Partial<RateLimitPolicy>;
  cache?: Partial<CachePolicy>;
  security?: Partial<SecurityPolicy>;
  createdAt: Date;
  updatedAt: Date;
}
