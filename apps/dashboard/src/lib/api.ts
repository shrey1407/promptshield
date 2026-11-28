import type {
  AlertItem,
  ApiKeyItem,
  BillingRow,
  BudgetItem,
  ChatResponse,
  CompareResult,
  CostSlice,
  CreatedApiKey,
  EffectivePolicy,
  ExplainResult,
  Forecast,
  Latency,
  LiveModels,
  LogsPage,
  MetaInfo,
  ModelInfo,
  Overview,
  ProviderHealthView,
  ProviderInfo,
  ScorecardItem,
  SecurityEventItem,
  LearnedThresholdItem,
  TemplateItem,
  UsagePoint,
  UserItem,
} from './types';

import { getToken, handleUnauthorized } from './auth';

export interface Range {
  from?: string;
  to?: string;
}

function qs(params: object): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '');
  if (entries.length === 0) return '';
  return '?' + entries.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
}

function headers(): Record<string, string> {
  return { authorization: `Bearer ${getToken()}`, 'content-type': 'application/json' };
}

async function handle<T>(res: Response): Promise<T> {
  if (!res.ok) {
    // Session expired / invalid → bounce to login.
    if (res.status === 401) handleUnauthorized();
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(body.error?.message ?? `request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

async function get<T>(path: string): Promise<T> {
  return handle<T>(await fetch(path, { headers: headers() }));
}
async function post<T>(path: string, body: unknown): Promise<T> {
  return handle<T>(await fetch(path, { method: 'POST', headers: headers(), body: JSON.stringify(body) }));
}
async function patch<T>(path: string, body: unknown): Promise<T> {
  return handle<T>(await fetch(path, { method: 'PATCH', headers: headers(), body: JSON.stringify(body) }));
}
async function put<T>(path: string, body: unknown): Promise<T> {
  return handle<T>(await fetch(path, { method: 'PUT', headers: headers(), body: JSON.stringify(body) }));
}
async function del<T>(path: string): Promise<T> {
  return handle<T>(await fetch(path, { method: 'DELETE', headers: headers() }));
}

/** Shape of a POST /v1/chat request the Playground composes. */
export interface ChatRequestBody {
  provider?: string;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  params?: {
    temperature?: number;
    max_tokens?: number;
    stream?: boolean;
    optimize?: boolean;
  };
  routing?: {
    strategy?: 'explicit' | 'cheapest' | 'fastest' | 'fallback' | 'balanced';
    candidates?: Array<{ provider: string; model: string }>;
  };
}

/** SSE chunk shape emitted by the gateway for streaming chat. */
export interface StreamChunk {
  delta?: string;
  finish_reason?: string;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

/**
 * Stream POST /v1/chat over SSE. Calls onDelta per token chunk; resolves with the final chunk
 * (finish_reason + usage). Throws on gateway error (surfaced as an SSE `error` event or non-2xx).
 */
export async function chatStream(
  body: ChatRequestBody,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<StreamChunk> {
  const res = await fetch('/v1/chat', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ ...body, params: { ...body.params, stream: true } }),
    signal,
  });
  if (!res.ok || !res.body) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(errBody.error?.message ?? `request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let last: StreamChunk = {};
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';
    for (const evt of events) {
      const line = evt.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return last;
      const parsed = JSON.parse(data) as StreamChunk & { error?: { message?: string } };
      // The gateway surfaces mid-stream failures as `event: error\ndata: {"error":…}` — the data
      // line carries the error payload, so check it here (the SSE `event:` line has no data of its own).
      if (parsed.error) throw new Error(parsed.error.message ?? 'stream error');
      if (parsed.delta) onDelta(parsed.delta);
      last = { ...last, ...parsed };
    }
  }
  return last;
}

export const api = {
  meta: () => get<MetaInfo>(`/api/meta`),
  models: () => get<{ data: ModelInfo[] }>(`/api/models`),
  modelsLive: (provider: string) => get<LiveModels>(`/api/models/live?provider=${encodeURIComponent(provider)}`),
  compare: (body: {
    messages: Array<{ role: string; content: string }>;
    targets: Array<{
      provider: string;
      model: string;
      pricing?: { inputPer1kMicros: number; outputPer1kMicros: number; currency: string };
    }>;
    samples?: number;
    params?: { temperature?: number; maxTokens?: number };
    summarize?: boolean;
  }) => post<CompareResult>(`/api/compare`, body),
  chat: (body: ChatRequestBody) => post<ChatResponse>(`/v1/chat`, body),
  overview: (r: Range) => get<Overview>(`/api/analytics/overview${qs(r)}`),
  usage: (r: Range) => get<UsagePoint[]>(`/api/analytics/usage${qs(r)}`),
  cost: (r: Range, groupBy: string) =>
    get<CostSlice[]>(`/api/analytics/cost${qs({ ...r, groupBy })}`),
  latency: (r: Range) => get<Latency>(`/api/analytics/latency${qs(r)}`),
  forecast: () => get<Forecast>(`/api/analytics/forecast`),
  topTeams: (r: Range) => get<CostSlice[]>(`/api/analytics/top-teams${qs(r)}`),
  logs: (params: Range & { provider?: string; status?: string; limit?: number; cursor?: string }) =>
    get<LogsPage>(`/api/logs${qs(params)}`),
  explainLog: (body: { provider?: string; model?: string; status?: string; error?: { type?: string; code?: string; message?: string } | null }) =>
    post<ExplainResult>(`/api/logs/explain`, body),
  providers: () => get<{ data: ProviderInfo[] }>(`/api/providers`),
  securityEvents: () => get<SecurityEventItem[]>(`/api/security/events`),
  // Adaptive-threshold feedback loop (SECURITY_FUSION_ADAPTIVE).
  securityFeedback: (id: string, label: 'tp' | 'fp') =>
    post<{ category: string; value: number; samples: number }>(`/api/security/events/${id}/feedback`, { label }),
  learnedThresholds: () => get<LearnedThresholdItem[]>(`/api/security/thresholds`),
  resetThreshold: (category: string) =>
    post<{ ok: boolean }>(`/api/security/thresholds/${category}/reset`, {}),
  alerts: () => get<AlertItem[]>(`/api/alerts`),
  updateAlert: (id: string, status: 'acknowledged' | 'resolved') =>
    patch<AlertItem>(`/api/alerts/${id}`, { status }),
  budgets: () => get<BudgetItem[]>(`/api/budgets`),
  createBudget: (body: {
    window: 'daily' | 'monthly';
    limitUsd: number;
    onExceed: 'warn' | 'block';
    projectId?: string;
  }) => post<BudgetItem>(`/api/budgets`, body),
  health: () => get<ProviderHealthView[]>(`/api/health/providers`),
  billing: () => get<BillingRow[]>(`/api/billing/providers`),
  scorecards: () => get<ScorecardItem[]>(`/api/eval/scorecards`),
  runEval: (targets: Array<{ provider: string; model: string }>) =>
    post<ScorecardItem[]>(`/api/eval/run`, { targets }),
  prompts: () => get<TemplateItem[]>(`/api/prompts`),
  listKeys: () => get<ApiKeyItem[]>(`/api/keys`),
  createKey: (body: { name: string; role?: string; scopes?: string[]; allowedProviders?: string[] | null; expiresAt?: string | null }) =>
    post<CreatedApiKey>(`/api/keys`, body),
  revokeKey: (id: string) => del<ApiKeyItem>(`/api/keys/${id}`),
  listUsers: () => get<UserItem[]>(`/api/users`),
  createUser: (body: { email: string; password: string; name?: string; role?: string }) =>
    post<UserItem>(`/api/users`, body),
  deleteUser: (id: string) => del<{ ok: boolean }>(`/api/users/${id}`),
  getPolicy: () => get<EffectivePolicy>(`/api/settings/policy`),
  updatePolicy: (patch: {
    rateLimit?: { requestsPerMin?: number };
    cache?: { enabled?: boolean; ttlSeconds?: number; scope?: string; semantic?: boolean };
    security?: { enabled?: boolean; onViolation?: string; scanResponses?: boolean; injectionLlm?: boolean; piiNer?: boolean; secretsScanner?: boolean; fusion?: boolean };
  }) => put<EffectivePolicy>(`/api/settings/policy`, patch),
};
