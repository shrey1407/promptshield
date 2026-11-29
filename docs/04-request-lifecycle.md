# 4. Internal Request Lifecycle

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

This is the hot path for `POST /v1/chat`. Every stage can short-circuit with a typed error.
Stages 1–7 are the **middleware pipeline** ([doc 8](08-middleware-pipeline.md)); stages 8–13
are the `ChatService` use-case; stages 11–13 are async off the [event bus](09-event-flow.md).

## 4.1 Stages

```mermaid
flowchart TD
    IN([POST /v1/chat]) --> S1[1. Ingress + RequestContext<br/>correlation id, start timer]
    S1 --> S2[2. Authenticate<br/>API key -> org/project/apiKey/user]
    S2 --> S3[3. Authorize / scope check]
    S3 --> S4[4. Rate limit<br/>requests-per-window]
    S4 --> S5[5. Budget guard<br/>projected spend vs cap]
    S5 --> S6[6. Security scan<br/>PII/secret/injection]
    S6 --> S7[7. Cache lookup]
    S7 -->|hit| HIT[Return cached response<br/>emit cache.hit]
    S7 -->|miss| S8[8. Route -> select adapter]
    S8 --> S9[9. Provider call<br/>adapter.chat / stream]
    S9 --> S10[10. Normalize response<br/>usage + cost]
    S10 --> S11[11. Cache store]
    S11 --> OUT([Return response])
    S10 -. emit request.completed .-> BUS[(Event Bus)]
    S9 -. on error emit request.failed .-> BUS
    BUS --> W1[Usage recorder]
    BUS --> W2[Analytics aggregator]
    BUS --> W3[Audit / Alerts]
```

## 4.2 Stage detail

| # | Stage | Reads | Writes / effect | Fail mode |
|---|-------|-------|-----------------|-----------|
| 1 | **Ingress** | headers, body | builds `RequestContext` (correlationId, receivedAt) | `400` malformed |
| 2 | **Authenticate** | `Authorization: Bearer psk_...` | resolves org/project/apiKey/user via `ApiKeyRepository` (Redis-cached) | `401` invalid/expired |
| 3 | **Authorize** | apiKey scopes, route, requested provider | allow/deny | `403` out of scope |
| 4 | **Rate limit** | policy for user/project/org | atomic Redis counter decrement | `429` + `Retry-After` |
| 5 | **Budget guard** | budgets + Redis spend counters | estimates request cost, compares to remaining | `402/429` if hard cap; warn if soft |
| 6 | **Security scan** | messages | runs detectors; per policy `log`/`redact`/`block` | `422` on block; mutates body on redact |
| 7 | **Cache lookup** | normalized request hash | Redis GET | — (miss continues) |
| 8 | **Route** | provider+model (MVP explicit) | picks `ProviderAdapter` from registry | `400` unknown provider/model, `503` none healthy |
| 9 | **Provider call** | normalized request | HTTP to provider with timeout+retry+circuit-breaker | mapped `502/503/504` |
| 10 | **Normalize** | provider response | unified shape; token usage; `estimateCost` | — |
| 11 | **Cache store** | response + TTL policy | Redis SET | best-effort |
| 12 | **Meter (async)** | context + usage | persist `RequestRecord`; increment spend/rollups | logged, non-blocking |
| 13 | **Audit/Alert (async)** | events | evaluate alert rules; dispatch | logged, non-blocking |

## 4.3 The RequestContext object

A single correlation object threaded through the pipeline and into the service. It is the
only "global" per request and carries everything downstream needs — no re-lookups.

```
RequestContext {
  correlationId: string
  receivedAt: number
  organization: { id, name }
  project: { id, name }
  apiKey: { id, scopes }
  user: { id, roles }
  policy: { rateLimit, budget, security, cache }   // resolved effective policy
  request: NormalizedChatRequest                    // provider, model, messages, metadata
  flags: { cacheHit?, redacted?, degraded? }
  usage?: TokenUsage
  cost?: Cost
}
```

Effective **policy** is resolved once (org defaults ← project overrides ← key overrides) and
cached, so stages 4–7 and 11 read from `ctx.policy` rather than the database.

## 4.4 Streaming path

For `stream: true`, stages 1–8 are identical. At stage 9 the adapter returns an
`AsyncIterable` of normalized chunks that are piped to the client as SSE. Usage is summed as
chunks flow; caching of streamed responses is deferred until the final chunk, and
`request.completed` is emitted after the stream closes. If the client disconnects, a
`request.failed{reason: client_abort}` is emitted with partial usage.

## 4.5 Error handling

- All failures become typed domain errors (`PolicyViolation`, `BudgetExceeded`,
  `RateLimited`, `SecurityBlocked`, `ProviderError`, `AdapterTimeout`).
- A single `error-handler` middleware maps them to HTTP status + a stable error body:
  `{ error: { type, message, code, correlationId } }`.
- `correlationId` is always returned so a request can be traced to its `RequestRecord` and
  audit/event trail.
- Provider errors are normalized across vendors so clients see one error contract regardless
  of which provider was hit.

## 4.6 Latency budget (target, cache miss)

| Segment | Target overhead |
|---------|-----------------|
| Auth (Redis-cached) | < 2 ms |
| Rate + budget (Redis) | < 2 ms |
| Security scan (regex/heuristic) | < 5 ms |
| Cache lookup | < 2 ms |
| **PromptShield overhead total** | **< ~15 ms** |
| Provider call | dominant (100 ms–seconds) |

Everything expensive (detailed persistence, aggregation, alerting) is pushed to workers so
the added overhead over calling the provider directly stays in the low tens of milliseconds.
