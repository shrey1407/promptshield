/**
 * Event catalog. Producers publish; workers subscribe. See docs/09-event-flow.md.
 * Payloads are intentionally forward-compatible (consumers tolerate extra fields).
 */
import type { Cost, ModelId, ProviderName, TokenUsage } from './value-objects';
import type { RequestStatus } from './entities';

export type EventName =
  | 'request.received'
  | 'request.completed'
  | 'request.failed'
  | 'cache.hit'
  | 'cache.miss'
  | 'ratelimit.exceeded'
  | 'budget.threshold'
  | 'budget.exceeded'
  | 'security.violation'
  | 'provider.health.changed'
  | 'audit.action'
  | 'alert.triggered';

export type SecurityCategory =
  | 'email'
  | 'phone'
  | 'credit_card'
  | 'api_key'
  | 'jwt'
  | 'password'
  | 'secret'
  | 'private_key'
  | 'connection_string'
  | 'aadhaar'
  | 'pan'
  | 'ssn'
  | 'national_id'
  | 'tax_id'
  | 'passport'
  | 'bank_account'
  | 'otp'
  | 'pin'
  | 'cvv'
  | 'iban'
  | 'ip_address'
  | 'crypto_wallet'
  // Free-form PII from the multilingual NER model (names/addresses/orgs across languages).
  | 'person'
  | 'location'
  | 'organization'
  | 'prompt_injection';

export type SecurityAction = 'log' | 'redact' | 'block';

export interface SecurityViolationPayload {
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
  sample?: string;
  /** Fusion: top region's fused confidence + its category (for adaptive-threshold feedback). */
  fusedScore?: number;
  topCategory?: SecurityCategory;
}

export interface BudgetEventPayload {
  organizationId: string;
  projectId?: string | null;
  budgetId: string;
  window: 'daily' | 'monthly';
  limitMicros: number;
  spentMicros: number;
  pct: number;
  currency: string;
}

export interface AlertTriggeredPayload {
  alertId: string;
  organizationId: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  context: Record<string, unknown>;
}

export interface AuditActionPayload {
  organizationId: string;
  actor: { userId?: string; apiKeyId?: string };
  action: string;
  target: { type: string; id: string };
  before?: unknown;
  after?: unknown;
}

export interface DomainEvent<P = unknown> {
  name: EventName;
  organizationId: string;
  correlationId?: string;
  occurredAt: number;
  payload: P;
}

export interface RequestCompletedPayload {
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
  metadata?: Record<string, unknown>;
  /** Present only when LOG_PROMPTS is enabled (may be redacted by the security stage). */
  prompt?: Array<{ role: string; content: string }>;
  response?: string;
}

export interface RequestFailedPayload {
  correlationId: string;
  organizationId: string;
  projectId: string;
  apiKeyId: string;
  userId: string;
  provider: ProviderName;
  model: ModelId;
  latencyMs: number;
  error: { type: string; code: string; message?: string };
  /** Present only when LOG_PROMPTS is enabled (may be redacted by the security stage). */
  prompt?: Array<{ role: string; content: string }>;
}

export const makeEvent = <P>(
  name: EventName,
  organizationId: string,
  payload: P,
  occurredAt: number,
  correlationId?: string,
): DomainEvent<P> => ({ name, organizationId, payload, occurredAt, correlationId });
