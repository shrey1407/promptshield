/**
 * Provider-agnostic chat shapes. Adapters translate these to/from vendor formats
 * so nothing outside packages/providers knows a vendor's wire format.
 */
import type { ModelId, ModelPricing, ProviderName, TokenUsage } from './value-objects';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  name?: string;
}

export interface ChatParams {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stop?: string[];
  stream?: boolean;
  /** Phase 6: apply deterministic prompt optimization (whitespace/dedup) before sending. */
  optimize?: boolean;
}

export type RoutingStrategyName = 'explicit' | 'cheapest' | 'fastest' | 'fallback' | 'balanced';

export interface RoutingCandidate {
  provider: ProviderName;
  model: ModelId;
}

export interface RoutingSpec {
  strategy?: RoutingStrategyName;
  /** Equivalent (provider, model) targets to route across. Defaults to the explicit one. */
  candidates?: RoutingCandidate[];
}

export interface NormalizedChatRequest {
  provider: ProviderName;
  model: ModelId;
  messages: ChatMessage[];
  params?: ChatParams;
  routing?: RoutingSpec;
  metadata?: Record<string, unknown>;
}

export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error';

export interface NormalizedChatResponse {
  message: { role: 'assistant'; content: string };
  usage: TokenUsage;
  finishReason: FinishReason;
  /** Original provider payload, retained for debugging. */
  raw?: unknown;
}

export interface NormalizedChunk {
  delta: string;
  finishReason?: FinishReason;
  /** Present on the terminal chunk when the provider reports usage inline. */
  usage?: TokenUsage;
}

export interface NormalizedEmbeddingRequest {
  provider: ProviderName;
  model: ModelId;
  input: string[];
  metadata?: Record<string, unknown>;
}

export interface NormalizedEmbeddingResponse {
  model: ModelId;
  embeddings: number[][];
  usage: TokenUsage;
  raw?: unknown;
}

export interface ModelDescriptor {
  id: ModelId;
  contextWindow: number;
  pricing: ModelPricing;
}

export interface ProviderCapabilities {
  chat: boolean;
  stream: boolean;
  embeddings: boolean;
}

/** `unconfigured`: the provider needs an API key and has none — not probed, never alerts. */
export type ProviderHealthStatus = 'healthy' | 'degraded' | 'down' | 'unconfigured';

export interface HealthProbe {
  status: ProviderHealthStatus;
  latencyMs: number;
  checkedAt: Date;
  detail?: string;
}

export interface BillingInfo {
  provider: string;
  available: boolean;
  balanceMicros?: number;
  currency?: string;
  /** Human-readable balance/quota when it isn't a USD amount (e.g. "12,345 chars left"). */
  display?: string;
  /** Grouping label: 'llm' | 'search' | 'scrape' | 'voice' | 'tools' | 'other'. */
  category?: string;
  detail?: string;
}

/** Resolved credential + per-call context handed to an adapter. Never logged. */
export interface AdapterContext {
  credential: { apiKey?: string; baseUrl?: string };
  signal: AbortSignal;
  correlationId: string;
}
