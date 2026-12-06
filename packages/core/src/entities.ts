/**
 * Domain entities. Tenancy hierarchy: Organization -> Project -> ApiKey -> User.
 * These are persistence-agnostic; repositories map them to/from storage.
 */
import type { Cost, ModelId, ProviderName, TokenUsage } from './value-objects';
import type { ChatMessage, ProviderHealthStatus } from './chat';
import type { SecurityAction, SecurityCategory } from './events';

export type Role = 'owner' | 'admin' | 'member' | 'viewer';

/** Role hierarchy for RBAC checks. Higher rank ⇒ more privilege. */
export const ROLE_RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export const roleAllows = (role: Role, min: Role): boolean => ROLE_RANK[role] >= ROLE_RANK[min];

export interface Organization {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
}

export interface Project {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  createdAt: Date;
}

export interface User {
  id: string;
  organizationId: string;
  /** The user's default project — carried into their dashboard session so traffic, budgets, and
   * cache attribute to a real project, not the org. */
  projectId?: string;
  email: string;
  name: string;
  role: Role;
  /** scrypt password hash ("scrypt:salt:hash") for dashboard login. Absent = no password login. */
  passwordHash?: string | null;
  createdAt: Date;
}

export type ApiKeyScope = 'chat' | 'embeddings' | 'completions';
export type ApiKeyStatus = 'active' | 'revoked';

export interface ApiKey {
  id: string;
  organizationId: string;
  projectId: string;
  userId: string;
  name: string;
  /** RBAC role this key acts with (denormalized from its owning user). */
  role: Role;
  /** Human-visible prefix, e.g. "psk_dev_local" -> "psk_dev". Never the full secret. */
  prefix: string;
  /** sha-256 hex of the raw secret. The raw secret is never stored. */
  hash: string;
  scopes: ApiKeyScope[];
  /** null = all providers allowed. */
  allowedProviders: ProviderName[] | null;
  status: ApiKeyStatus;
  createdAt: Date;
  expiresAt?: Date | null;
  lastUsedAt?: Date | null;
}

/** `cancelled`: the client disconnected mid-stream; usage/cost cover only what was generated. */
export type RequestStatus =
  'success' | 'error' | 'cached' | 'blocked' | 'rate_limited' | 'cancelled';

/** One row per gateway request — the usage log. */
export interface RequestRecord {
  id: string;
  correlationId: string;
  organizationId: string;
  projectId: string;
  apiKeyId: string;
  userId: string;
  provider: ProviderName;
  model: ModelId;
  status: RequestStatus;
  cacheHit: boolean;
  latencyMs: number;
  usage: TokenUsage;
  cost: Cost;
  /** True when the model has no known price, so `cost` is $0 rather than real spend. */
  pricingUnknown?: boolean;
  error?: { type: string; code: string; message?: string } | null;
  metadata?: Record<string, unknown>;
  /** Captured only when LOG_PROMPTS is enabled (may be redacted by the security stage). */
  prompt?: Array<{ role: string; content: string }> | null;
  response?: string | null;
  createdAt: Date;
}

export type RollupDimension = 'day' | 'month';

/** Pre-aggregated usage/cost, one row per (dimension, period, provider, project, user, model). */
export interface CostRollup {
  id: string;
  organizationId: string;
  dimension: RollupDimension;
  period: string; // 'YYYY-MM-DD' (day) or 'YYYY-MM' (month), UTC
  provider: string;
  projectId: string;
  userId: string;
  model: string;
  requests: number;
  cacheHits: number;
  errorCount: number;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  currency: string;
  latencySumMs: number;
  latencyMaxMs: number;
  updatedAt: Date;
}

/** Cache-hit analytics (metadata only; the payload lives in the CacheStore). */
export interface CacheEntry {
  id: string;
  organizationId: string;
  projectId: string;
  keyHash: string;
  provider: ProviderName;
  model: ModelId;
  hitCount: number;
  tokensSaved: number;
  costSavedMicros: number;
  currency: string;
  createdAt: Date;
  lastHitAt: Date;
}

export type BudgetWindow = 'daily' | 'monthly';

export interface Budget {
  id: string;
  organizationId: string;
  projectId?: string | null;
  window: BudgetWindow;
  limitMicros: number;
  currency: string;
  onExceed: 'warn' | 'block';
  /** Fractions (0–1) at which a budget.threshold event fires, e.g. [0.8]. */
  thresholds: number[];
  createdAt: Date;
  updatedAt: Date;
}

export interface SecurityEvent {
  id: string;
  correlationId: string;
  organizationId: string;
  projectId: string;
  apiKeyId: string;
  userId: string;
  provider: string;
  model: string;
  action: SecurityAction;
  severity: 'low' | 'medium' | 'high';
  categories: Array<{ category: SecurityCategory; count: number }>;
  /** Redacted sample of the offending text (secrets/PII masked, injection kept visible). */
  sample?: string | null;
  /** Fusion: the top region's fused confidence + its category — the label target for feedback. */
  fusedScore?: number | null;
  topCategory?: SecurityCategory | null;
  /** Operator labels for the adaptive-threshold loop — at most one per user. */
  feedback?: SecurityFeedback[];
  createdAt: Date;
}

export type SecurityFeedbackLabel = 'tp' | 'fp';

export interface SecurityFeedback {
  userId: string;
  label: SecurityFeedbackLabel;
  createdAt: Date;
}

/** Owner of gateway-wide records (provider-health + low-credit alerts); every org can see them. */
export const SYSTEM_ORGANIZATION_ID = 'system';

export type AlertStatus = 'firing' | 'acknowledged' | 'resolved';

export interface Alert {
  id: string;
  organizationId: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  status: AlertStatus;
  message: string;
  context: Record<string, unknown>;
  dedupeKey: string;
  count: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt?: Date | null;
}

export interface AuditLog {
  id: string;
  organizationId: string;
  actor: { userId?: string; apiKeyId?: string };
  action: string;
  target: { type: string; id: string };
  before?: unknown;
  after?: unknown;
  createdAt: Date;
}

export interface ProviderHealth {
  id: string;
  provider: ProviderName;
  status: ProviderHealthStatus;
  latencyMs: number;
  successRate: number;
  errorRate: number;
  checkedAt: Date;
  detail?: string;
}

// ── Phase 6: prompt versioning + A/B, evaluation ──────────────────────────────

export interface PromptVariant {
  id: string;
  label: string;
  /** Messages may contain {{variable}} placeholders. */
  messages: ChatMessage[];
  /** Relative A/B weight (>=0). */
  weight: number;
}

export interface PromptTemplate {
  id: string;
  organizationId: string;
  name: string;
  variants: PromptVariant[];
  createdAt: Date;
  updatedAt: Date;
}

export interface EvalScorecard {
  id: string;
  runId: string;
  organizationId: string;
  provider: string;
  model: string;
  promptsEvaluated: number;
  passRate: number;
  avgScore: number;
  avgLatencyMs: number;
  avgCostMicros: number;
  createdAt: Date;
}
