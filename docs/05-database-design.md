# 5. Database Design

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

Two stores, clear split of duty:

- **MongoDB** — system of record. Config (orgs/projects/keys/policies/budgets), the usage
  log (`requests`), audit, alerts, health snapshots.
- **Redis** — hot state. Auth/policy cache, rate-limit + spend counters, prompt cache
  payloads, live health status, pub/sub event bus.

All documents are multi-tenant: every collection except `organizations` carries
`organizationId`, and most also carry `projectId`.

## 5.1 MongoDB collections

### organizations
```
{ _id, name, slug, plan, settings, createdAt, updatedAt }
```

### projects
```
{ _id, organizationId, name, slug, description,
  defaultPolicyId, createdAt, updatedAt }
```
Index: `{ organizationId: 1, slug: 1 }` unique.

### users
```
{ _id, organizationId, email, name, role,        // owner|admin|member|viewer
  status, createdAt, updatedAt }
```
Index: `{ organizationId: 1, email: 1 }` unique.

### apiKeys
```
{ _id, organizationId, projectId, userId,
  name, prefix,                 // e.g. "psk_live_ab12" shown in UI
  hash,                         // sha-256 of the secret; raw never stored
  scopes: [ "chat", "embeddings", ... ],
  allowedProviders: [ ... ] | null,
  status,                       // active|revoked
  expiresAt, lastUsedAt, createdAt }
```
Index: `{ hash: 1 }` unique; `{ organizationId: 1, projectId: 1 }`.

### providerConfigs
```
{ _id, organizationId, provider,          // "openai" | "anthropic" | ...
  label, credentialRef,                   // secret manager ref, not the raw key
  baseUrl?, enabled, defaultModel?,
  pricingOverride?, createdAt, updatedAt }
```
Index: `{ organizationId: 1, provider: 1 }`.

### requests  (the usage log — highest volume)
```
{ _id, correlationId, organizationId, projectId, apiKeyId, userId,
  provider, model,
  status,                       // success|error|blocked|rate_limited|cached
  cacheHit: bool,
  latencyMs,
  usage: { promptTokens, completionTokens, totalTokens },
  cost: { amount, currency, breakdown: { input, output } },
  security: { violations: [ { category, severity } ], action },
  error?: { type, code },
  requestBytes, responseBytes,
  createdAt }                   // timestamp
```
Indexes:
- `{ organizationId: 1, createdAt: -1 }` — primary analytics scan
- `{ projectId: 1, createdAt: -1 }`, `{ userId: 1, createdAt: -1 }`
- `{ provider: 1, model: 1, createdAt: -1 }`
- `{ correlationId: 1 }`
- **TTL** on `createdAt` (configurable raw-retention, e.g. 90d) — rollups outlive raw rows.
- Consider a **time-series collection** (Mongo 5+) or monthly sharding for very high volume.

### costRollups  (pre-aggregated analytics)
```
{ _id, organizationId, dimension,      // "day"|"month"
  period,                              // "2026-07-27" | "2026-07"
  groupBy: { provider?, projectId?, userId?, model? },
  requests, promptTokens, completionTokens,
  cost, cacheHits, errorCount, latencyP50, latencyP95,
  updatedAt }
```
Written by the aggregator worker; powers dashboards without scanning `requests`.
Index: `{ organizationId: 1, dimension: 1, period: -1 }`.

### policies
```
{ _id, organizationId, projectId?, name,
  rateLimit: { requestsPerMin, tokensPerDay?, burst? },
  budget:    { dailyUsd?, monthlyUsd?, onExceed },   // warn|block
  security:  { detectors: [...], onViolation, scanResponses },
  cache:     { enabled, ttlSeconds, scope },
  createdAt, updatedAt }
```
Effective policy = org default ← project override ← key override (resolved in pipeline).

### budgets
```
{ _id, organizationId, projectId?, userId?,
  window,                      // daily|monthly
  limitUsd, spentUsd,          // spent mirrored from Redis, reconciled periodically
  thresholds: [0.8, 1.0], onExceed, resetsAt, createdAt, updatedAt }
```

### providerHealth
```
{ _id, organizationId?, provider, model?,
  status,                      // healthy|degraded|down
  latencyP50, latencyP95, successRate, errorRate,
  rateLimitRemaining?, checkedAt }
```
Index: `{ provider: 1, checkedAt: -1 }`. Latest-per-provider surfaced to the dashboard.

### auditLogs
```
{ _id, organizationId, actor: { userId, apiKeyId? },
  action,                      // apiKey.created | budget.changed | provider.added | user.deleted ...
  target: { type, id },
  before?, after?, ip, userAgent, createdAt }
```
Index: `{ organizationId: 1, createdAt: -1 }`, `{ action: 1 }`. Append-only.

### alerts
```
{ _id, organizationId, type,   // budget_exceeded|high_latency|provider_down|low_credits|
                               // large_prompt|prompt_injection|repeated_failures
  severity, status,            // firing|resolved|acknowledged
  message, context, channelsNotified: [...],
  firstSeenAt, lastSeenAt, resolvedAt }
```

### alertRules
```
{ _id, organizationId, type, condition, threshold, window,
  channels: [channelId...], throttleSeconds, enabled }
```

### cacheEntries  (metadata only; payload in Redis)
```
{ _id, organizationId, projectId, keyHash, provider, model,
  hitCount, tokensSaved, costSaved, createdAt, lastHitAt, expiresAt }
```
Powers cache-analytics without reading Redis payloads.

## 5.2 Redis keyspaces

| Purpose | Key pattern | Type | Notes |
|---------|-------------|------|-------|
| API-key resolution cache | `auth:key:{hash}` | hash | short TTL; invalidated on key change |
| Effective policy cache | `policy:{scopeId}` | hash | invalidated on policy update |
| Rate limit | `rl:{scope}:{id}:{window}` | string/int | token bucket / fixed window, `EXPIRE` |
| Spend counter | `budget:{scope}:{id}:{period}` | float | incremented post-call; reconciled to Mongo |
| Prompt cache payload | `cache:{keyHash}` | string(JSON) | TTL per policy; value = normalized response |
| Provider health (live) | `health:{provider}` | hash | last status/latency; TTL as heartbeat |
| Event bus | `events` / channels | pub/sub or Streams | Streams preferred (durable, consumer groups) |
| Idempotency | `idem:{key}` | string | optional client idempotency keys |

**Cache key derivation:** `keyHash = sha256(provider + model + normalizedMessages +
relevantParams)`. Normalization strips volatile fields (request id, timestamps) and sorts
keys so semantically identical requests collide. Cache scope (`org` vs `project` vs `global`)
is set by policy.

## 5.3 Data lifecycle & retention

```mermaid
flowchart LR
    R[requests raw] -- aggregate --> RO[costRollups]
    R -- TTL 90d --> X[(expired)]
    RO -- kept long-term --> RO
    RC[Redis cache] -- TTL --> X
    RL[Redis counters] -- window EXPIRE --> X
```

- Raw `requests` expire on a configurable TTL; **rollups are permanent**, so historical
  analytics survive raw-row expiry.
- Secrets (provider keys, API-key secrets) are **never** stored raw: API keys as salted
  hashes, provider credentials via a secret-manager reference (`credentialRef`).
- Budgets/counters live in Redis for speed and are reconciled to Mongo on a schedule and at
  window rollover, so a Redis flush cannot lose billing truth beyond the last interval.

## 5.4 Why this split

- Mongo's flexible documents fit heterogeneous provider metadata and evolving policy shapes
  without migrations for every field.
- Redis gives single-digit-millisecond counters and cache reads on the hot path.
- Pre-aggregation (`costRollups`) keeps dashboards fast regardless of traffic volume — the
  gateway can log millions of `requests` while the UI reads small rollup documents.
