/**
 * Ports — the interfaces the application layer depends on. Concrete adapters live
 * in packages/providers and apps/gateway/src/infrastructure and implement these.
 * Dependencies point inward: nothing here imports infrastructure.
 */
import type {
  AdapterContext,
  BillingInfo,
  HealthProbe,
  ModelDescriptor,
  NormalizedChatRequest,
  NormalizedChatResponse,
  NormalizedChunk,
  NormalizedEmbeddingRequest,
  NormalizedEmbeddingResponse,
  RoutingCandidate,
} from './chat';
import type { Policy } from './policy';
import type { ApiKey, User } from './entities';
import type { DomainEvent, EventName } from './events';
import type { Cost, ModelId, ProviderName, TokenUsage } from './value-objects';

/** The single interface every LLM provider implements. See docs/07-provider-adapters.md. */
export interface ProviderAdapter {
  readonly name: ProviderName;
  readonly capabilities: { chat: boolean; stream: boolean; embeddings: boolean };

  chat(req: NormalizedChatRequest, ctx: AdapterContext): Promise<NormalizedChatResponse>;
  stream?(req: NormalizedChatRequest, ctx: AdapterContext): AsyncIterable<NormalizedChunk>;
  embeddings?(
    req: NormalizedEmbeddingRequest,
    ctx: AdapterContext,
  ): Promise<NormalizedEmbeddingResponse>;

  /** Pre-flight prompt-side token estimate (fallback when provider omits usage). */
  countTokens(req: NormalizedChatRequest): TokenUsage;
  estimateCost(usage: TokenUsage, model: ModelId): Cost;
  /** Whether `estimateCost` has a real price for this model (vs a $0 fallback). Omitted ⇒ known. */
  hasPricing?(model: ModelId): boolean;

  listModels(): ModelDescriptor[];
  healthCheck(ctx: AdapterContext): Promise<HealthProbe>;

  /** Optional — only where the provider exposes a billing/credits API. */
  getBilling?(ctx: AdapterContext): Promise<BillingInfo>;
}

export type ProviderFactory = (config: ProviderRuntimeConfig) => ProviderAdapter;

export interface ProviderRuntimeConfig {
  apiKey?: string;
  baseUrl?: string;
}

/** Registry of provider factories, keyed by provider name. */
export interface ProviderRegistry {
  register(name: ProviderName, factory: ProviderFactory): void;
  create(name: ProviderName, config: ProviderRuntimeConfig): ProviderAdapter;
  has(name: ProviderName): boolean;
  list(): ProviderName[];
}

/** Generic persistence port. Concrete repos are in infrastructure. */
export interface Repository<T extends { id: string }> {
  findById(id: string): Promise<T | null>;
  insert(entity: T): Promise<T>;
  update(id: string, patch: Partial<T>): Promise<T | null>;
  delete(id: string): Promise<boolean>;
}

export interface ApiKeyRepository extends Repository<ApiKey> {
  findByHash(hash: string): Promise<ApiKey | null>;
  listByOrganization(organizationId: string): Promise<ApiKey[]>;
}

export interface UserRepository extends Repository<User> {
  findByEmail(email: string): Promise<User | null>;
  listByOrganization(organizationId: string): Promise<User[]>;
}

import type {
  Alert,
  AlertStatus,
  AuditLog,
  Budget,
  CostRollup,
  EvalScorecard,
  PromptTemplate,
  ProviderHealth,
  RequestRecord,
  Role,
  RollupDimension,
  SecurityEvent,
  SecurityFeedback,
} from './entities';
import type { SecurityCategory } from './events';

export interface RequestQuery {
  organizationId: string;
  projectId?: string;
  provider?: string;
  model?: string;
  status?: string;
  from?: Date;
  to?: Date;
}

export interface RequestPage {
  items: RequestRecord[];
  nextCursor: string | null;
}

export interface RequestRepository extends Repository<RequestRecord> {
  /** Idempotent write keyed by correlationId (at-least-once event delivery). */
  upsertByCorrelationId(record: RequestRecord): Promise<void>;
  /** Cursor-paginated log listing, newest first. */
  list(query: RequestQuery, limit: number, cursor?: string): Promise<RequestPage>;
  /** Most expensive requests in range. */
  topByCost(query: RequestQuery, limit: number): Promise<RequestRecord[]>;
  /** Latency samples (capped) for percentile calc. */
  latencies(query: RequestQuery, cap: number): Promise<number[]>;
  /** Right-to-erasure: delete a user's raw request rows. Returns the count removed. */
  deleteByUser(organizationId: string, userId: string): Promise<number>;
}

/** Increment applied to a rollup bucket by the aggregator. */
export interface RollupDelta {
  organizationId: string;
  dimension: RollupDimension;
  period: string;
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
  latencyMs: number;
}

export interface RollupQuery {
  organizationId: string;
  dimension: RollupDimension;
  from?: string;
  to?: string;
  provider?: string;
  projectId?: string;
  userId?: string;
  model?: string;
}

export interface RollupRepository {
  /** Atomic upsert + increment of a rollup bucket. */
  increment(delta: RollupDelta): Promise<void>;
  /** Fetch matching rollup buckets (caller groups/sums as needed). */
  query(query: RollupQuery): Promise<CostRollup[]>;
  /** Idempotency guard: returns true only the first time a correlationId is seen. */
  markProcessed(correlationId: string): Promise<boolean>;
}

/** Key/value cache with TTL. Redis in prod, in-memory for dev/tests. */
export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export type EventHandler = (event: DomainEvent) => void | Promise<void>;

export interface EventBus {
  publish(event: DomainEvent): Promise<void>;
  subscribe(name: EventName, handler: EventHandler): void;
}

/** Result of resolving an inbound credential to a tenant. */
export interface AuthPrincipal {
  organizationId: string;
  projectId: string;
  apiKeyId: string;
  userId: string;
  role: Role;
  scopes: string[];
  allowedProviders: ProviderName[] | null;
}

export interface AuthStrategy {
  /** Resolve a bearer token to a principal, or null if invalid. */
  authenticate(token: string): Promise<AuthPrincipal | null>;
}

export interface Logger {
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  child(bindings: Record<string, unknown>): Logger;
}

/** Injectable clock for testable time. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the window refills enough to allow another request. */
  resetSeconds: number;
}

/** Atomic rate limiter. Redis token-bucket in prod, in-memory for dev/tests. */
export interface RateLimiter {
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/** Resolves provider credentials. Env-backed now; secret-manager-backed in Phase 4. */
export interface CredentialResolver {
  resolve(provider: ProviderName): Promise<ProviderRuntimeConfig>;
}

/** Loads stored policy overlays for a scope (org + optional project). */
export interface PolicyRepository {
  findForScope(organizationId: string, projectId?: string | null): Promise<Policy[]>;
  /** The org-level default overlay (projectId null), if one has been saved at runtime. */
  getOrgPolicy(organizationId: string): Promise<Policy | null>;
  /** Create or replace the org-level default overlay. */
  upsertOrgPolicy(policy: Policy): Promise<void>;
}

/** Records cache-hit analytics. */
export interface CacheEntryRepository {
  recordHit(params: {
    organizationId: string;
    projectId: string;
    keyHash: string;
    provider: ProviderName;
    model: ModelId;
    tokensSaved: number;
    costSavedMicros: number;
    currency: string;
  }): Promise<void>;
}

// ── Security ────────────────────────────────────────────────────────────────

export interface Detection {
  category: SecurityCategory;
  severity: 'low' | 'medium' | 'high';
  start: number;
  end: number;
  /** Optional model-reported confidence 0–1 (classifiers/NER). Used by cross-layer fusion; when
   * absent, fusion derives it from `severity`. */
  confidence?: number;
}

/** A single detector scans text for one category of sensitive/dangerous content. */
export interface Detector {
  readonly category: SecurityCategory;
  detect(text: string): Detection[];
}

export interface DetectorRegistry {
  register(detector: Detector): void;
  all(): Detector[];
}

export interface SecurityEventRepository {
  insert(event: SecurityEvent): Promise<void>;
  list(organizationId: string, limit: number): Promise<SecurityEvent[]>;
  /** Fetch one event within an org (adaptive-threshold feedback needs its fusedScore + category). */
  findById(organizationId: string, id: string): Promise<SecurityEvent | null>;
  /**
   * Atomically record one user's label on an event. Returns false — recording nothing — when that
   * user already labelled it (or the event isn't in the org), so each user gets one vote.
   */
  addFeedback(
    organizationId: string,
    eventId: string,
    feedback: SecurityFeedback,
  ): Promise<boolean>;
}

/** One learned redact threshold plus how many feedback labels shaped it (drives warmup + display). */
export interface LearnedThreshold {
  value: number;
  samples: number;
}

/**
 * Learned redact thresholds for the adaptive-threshold feedback loop (opt-in, fusion only). One
 * value per (organization, category); absent ⇒ the caller falls back to the static config default.
 */
export interface ThresholdRepository {
  /** All learned thresholds for an org (may be empty). */
  get(organizationId: string): Promise<Partial<Record<SecurityCategory, LearnedThreshold>>>;
  /** Persist a learned threshold for one (org, category). */
  set(organizationId: string, category: SecurityCategory, learned: LearnedThreshold): Promise<void>;
  /** Owner reset — drop a learned threshold so the category reverts to the static default. */
  clear(organizationId: string, category: SecurityCategory): Promise<void>;
}

// ── Budgets ─────────────────────────────────────────────────────────────────

/** Atomic spend counter (integer micro-units). Redis INCRBY / in-memory. */
export interface SpendStore {
  add(key: string, deltaMicros: number, ttlSeconds: number): Promise<number>;
  get(key: string): Promise<number>;
}

export interface BudgetRepository extends Repository<Budget> {
  findForScope(organizationId: string, projectId?: string | null): Promise<Budget[]>;
  list(organizationId: string): Promise<Budget[]>;
}

// ── Alerts ──────────────────────────────────────────────────────────────────

export interface AlertInput {
  organizationId: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  context: Record<string, unknown>;
  dedupeKey: string;
}

export interface AlertRepository {
  /** Upsert by (organizationId, dedupeKey); `fired` is true when the alert is new or the throttle elapsed. */
  record(input: AlertInput, throttleSeconds: number): Promise<{ alert: Alert; fired: boolean }>;
  /** Alerts visible to an org — its own plus gateway-wide (SYSTEM_ORGANIZATION_ID) ones — newest first. */
  list(organizationId: string, limit: number): Promise<Alert[]>;
  /**
   * Update an alert visible to the org (see `list`); null when there's no such alert. Gateway-wide
   * alerts are shared by every tenant, so callers pass `includeSystem = false` for non-admins.
   */
  setStatus(
    organizationId: string,
    id: string,
    status: AlertStatus,
    includeSystem?: boolean,
  ): Promise<Alert | null>;
}

export interface AlertChannel {
  readonly name: string;
  send(alert: Alert): Promise<void>;
}

export interface AlertChannelRegistry {
  register(channel: AlertChannel): void;
  all(): AlertChannel[];
}

// ── Audit ───────────────────────────────────────────────────────────────────

export interface AuditRepository {
  insert(log: AuditLog): Promise<void>;
  list(organizationId: string, limit: number): Promise<AuditLog[]>;
}

// ── Provider health ───────────────────────────────────────────────────────────

export interface ProviderHealthRepository {
  upsert(health: ProviderHealth): Promise<void>;
  latest(): Promise<ProviderHealth[]>;
  getByProvider(provider: string): Promise<ProviderHealth | null>;
}

// ── Routing (Phase 5) ─────────────────────────────────────────────────────────

export interface RoutingContext {
  /** Latency (ms) for a provider from health snapshots. No measurement ⇒ a large finite value (ranks
   * after every measured provider); unavailable ⇒ Infinity. */
  latencyOf(provider: string): number;
  /** Estimated cost (micro-units) of a nominal request for (provider, model); Infinity when the
   * model's price is unknown (never treated as free). */
  costOf(provider: string, model: string): number;
  /** Monotonic counter for round-robin / balanced strategies. */
  nextTick(): number;
}

/** Orders a candidate set; the chat service tries them in order (with fallback). */
export interface RoutingStrategy {
  readonly name: string;
  order(candidates: RoutingCandidate[], ctx: RoutingContext): RoutingCandidate[];
}

export interface RoutingStrategyRegistry {
  register(strategy: RoutingStrategy): void;
  get(name: string): RoutingStrategy | undefined;
  list(): string[];
}

// ── Semantic cache (Phase 5) ───────────────────────────────────────────────────

export interface SemanticCache {
  /** Return a cached value whose prompt embedding is ≥ threshold similar, else null. */
  lookup(scopeKey: string, text: string, threshold: number): Promise<string | null>;
  store(scopeKey: string, text: string, value: string, ttlSeconds: number): Promise<void>;
}

// ── Phase 6 (AI-native) ─────────────────────────────────────────────────────────

export interface PromptTemplateRepository extends Repository<PromptTemplate> {
  list(organizationId: string): Promise<PromptTemplate[]>;
}

export interface ScorecardRepository {
  insert(card: EvalScorecard): Promise<void>;
  list(organizationId: string, limit: number): Promise<EvalScorecard[]>;
}

/**
 * A non-LLM AI service whose balance/credits we track (Apify, ElevenLabs, …). Decoupled from
 * ProviderAdapter — these aren't chat providers, just credit sources for the control plane.
 */
export interface BalanceSource {
  readonly name: string;
  readonly category: string;
  /** Configured (its API key is present)? */
  enabled(): boolean;
  fetch(signal: AbortSignal): Promise<BillingInfo>;
}
