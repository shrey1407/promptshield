export interface Money {
  amountMicros: number;
  currency: string;
}

export interface Overview {
  requests: number;
  cost: Money;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHits: number;
  cacheHitRate: number;
  errorCount: number;
  errorRate: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
}

export interface UsagePoint {
  period: string;
  requests: number;
  costMicros: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHits: number;
}

export interface CostSlice {
  key: string;
  costMicros: number;
  requests: number;
  totalTokens: number;
}

export interface Latency {
  avgLatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  maxLatencyMs: number;
  sampleSize: number;
}

export interface Forecast {
  month: string;
  monthToDateMicros: number;
  projectedMicros: number;
  currency: string;
  daysElapsed: number;
  daysInMonth: number;
}

/**
 * Mirrors the gateway's RequestStatus. `cancelled`: the client disconnected mid-stream, so usage
 * and cost cover only what was generated. Blocked / rate-limited requests are recorded as
 * security / rate-limit events rather than in the request log.
 */
export type RequestStatus =
  'success' | 'error' | 'cached' | 'blocked' | 'rate_limited' | 'cancelled';

export interface LogItem {
  correlation_id: string;
  provider: string;
  model: string;
  status: RequestStatus;
  cache_hit: boolean;
  latency_ms: number;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  cost: { amount: number; currency: string };
  /** The model isn't in the pricing catalog, so `cost` is a placeholder $0, not real spend. */
  pricing_unknown?: boolean;
  error: { type: string; code: string; message?: string } | null;
  prompt: Array<{ role: string; content: string }> | null;
  response: string | null;
  created_at: string;
}

export interface ExplainResult {
  explanation: string;
  via: { provider: string; model: string };
}

export interface LogsPage {
  items: LogItem[];
  next_cursor: string | null;
}

export interface ProviderInfo {
  name: string;
  capabilities: { chat: boolean; stream: boolean; embeddings: boolean };
}

export interface MetaProvider {
  name: string;
  capabilities: { chat: boolean; stream: boolean; embeddings: boolean };
  local: boolean;
  configured: boolean;
}

export interface MetaInfo {
  version: string;
  defaultProvider: string;
  backends: { storage: string; cache: string; eventBus: string; role: string };
  features: {
    cache: { enabled: boolean; ttlSeconds: number; scope: string; semantic: boolean };
    security: {
      enabled: boolean;
      onViolation: string;
      scanResponses: boolean;
      storeSample: boolean;
      injectionLlm: boolean;
      injectionBackend: 'http' | 'llm';
      piiNer: boolean;
      piiNerWired: boolean;
      secretsScanner: boolean;
      secretsScannerWired: boolean;
      fusion: boolean;
      fusionAdaptive: boolean;
    };
    rateLimit: { rpm: number; apiRpm: number };
    routing: { strategy: string; retryMax: number };
    auth: { strategy: string };
    logging: { prompts: boolean; maxChars: number };
  };
  capabilities: {
    streaming: boolean;
    embeddings: boolean;
    audio: boolean;
    workflows: boolean;
    budgets: boolean;
    security: boolean;
  };
  providers: MetaProvider[];
}

export interface ModelInfo {
  id: string;
  provider: string;
  context_window: number;
  pricing: { input_per_1k_micros: number; output_per_1k_micros: number; currency: string };
}

// ── Provider comparison (POST /api/compare) ──────────────────────────────
export interface CompareCandidate {
  provider: string;
  model: string;
  ok: boolean;
  samples: number;
  latency: { avgMs: number; minMs: number; maxMs: number; p50Ms: number };
  cost: { avgMicros: number; currency: string };
  tokens: { prompt: number; completion: number; total: number; estimated: boolean };
  tokensPerSec: number;
  output: string;
  error?: string;
}

export interface CompareResult {
  results: CompareCandidate[];
  winners: { cheapest?: string; fastest?: string };
  summary?: string;
  summaryVia?: { provider: string; model: string };
  meta: { samples: number; temperature: number };
}

export interface LiveModels {
  provider: string;
  source: 'live' | 'catalog';
  error?: string;
  models: Array<{
    id: string;
    context_window?: number;
    pricing?: {
      input_per_1k_micros: number;
      output_per_1k_micros: number;
      currency: string;
    } | null;
  }>;
}

export interface ChatResponse {
  id: string;
  provider: string;
  model: string;
  message: { role: string; content: string };
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated: boolean;
  };
  cost: { amount: number; currency: string };
  cache: { hit: boolean };
  finish_reason: string;
  latency_ms: number;
  ab_variant?: string;
}

export interface SecurityEventItem {
  id: string;
  correlationId: string;
  provider: string;
  model: string;
  action: 'log' | 'redact' | 'block';
  severity: 'low' | 'medium' | 'high';
  categories: Array<{ category: string; count: number }>;
  sample?: string | null;
  /** Cross-layer fusion: top region's fused risk + category (present only on fusion events). */
  fusedScore?: number | null;
  topCategory?: string | null;
  createdAt: string;
}

/** A learned adaptive redact threshold for one (org, category) — GET /api/security/thresholds. */
export interface LearnedThresholdItem {
  category: string;
  value: number;
  samples: number;
  applied: boolean;
  effective: number;
}

export interface AlertItem {
  id: string;
  /** 'system' for gateway-wide alerts (provider health, low credits) shared by every org. */
  organizationId: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  status: 'firing' | 'acknowledged' | 'resolved';
  message: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface BudgetItem {
  id: string;
  projectId: string | null;
  window: 'daily' | 'monthly';
  limitMicros: number;
  currency: string;
  onExceed: 'warn' | 'block';
  thresholds: number[];
  createdAt: string;
}

export interface ProviderHealthView {
  provider: string;
  /** 'unconfigured' = no credential set (not probed); 'unknown' = not probed yet. */
  status: 'healthy' | 'degraded' | 'down' | 'unknown' | 'unconfigured';
  latencyMs: number;
  successRate: number;
  errorRate: number;
  checkedAt: string | null;
  detail?: string;
}

export interface BillingRow {
  provider: string;
  available: boolean;
  category: string;
  balance: { amount: number; currency: string } | null;
  display: string | null;
  detail: string | null;
}

export interface ScorecardItem {
  id: string;
  provider: string;
  model: string;
  passRate: number;
  avgScore: number;
  avgLatencyMs: number;
  avgCostMicros: number;
  promptsEvaluated: number;
  createdAt: string;
}

export interface TemplateItem {
  id: string;
  name: string;
  variants: Array<{ id: string; label: string; weight: number }>;
  createdAt: string;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  prefix: string;
  scopes: string[];
  allowedProviders: string[] | null;
  status: 'active' | 'revoked';
  createdAt: string;
  expiresAt?: string | null;
  lastUsedAt?: string | null;
}

export interface CreatedApiKey {
  apiKey: ApiKeyItem;
  secret: string;
}

export interface UserItem {
  id: string;
  organizationId: string;
  email: string;
  name: string;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  createdAt: string;
}

export interface EffectivePolicy {
  rateLimit: { requestsPerMin: number };
  cache: {
    enabled: boolean;
    ttlSeconds: number;
    scope: 'global' | 'org' | 'project';
    semantic: boolean;
    semanticThreshold: number;
  };
  security: {
    enabled: boolean;
    onViolation: 'log' | 'redact' | 'block';
    detectors: string[];
    scanResponses: boolean;
    injectionLlm: boolean;
    piiNer: boolean;
    secretsScanner: boolean;
    fusion: boolean;
  };
}
