# 16. Edge Cases & Hardening Catalog

The failure and corner cases PromptShield must handle to be production-grade, grouped by
subsystem. Each is an entry: **case → risk → handling (the required behavior + how it's
built/tested)**. The [development plan](15-development-plan.md) closes these per phase via the
`[EC-§...]` references; anchors below match those references.

> Rule: a feature is not "done" until its edge cases here have a defined behavior **and** a
> test. "We'll handle it later" is only acceptable if the default behavior is safe and logged.

---

## §auth — Authentication & tenancy {#auth}

| Case | Risk | Handling |
|------|------|----------|
| Revoked/rotated key still in Redis auth cache | request served after revocation | short TTL (≤30s) **and** explicit cache invalidation on key change (publish `key.changed`); revocation writes a Redis tombstone checked on hit |
| Expired key (`expiresAt` past) | unauthorized access | check expiry after lookup, even on cache hit; treat missing/expired as `401` |
| Key valid but scope/`allowedProviders` disallows request | privilege escalation | `authorize` stage checks scopes vs route + requested provider → `403` |
| Cross-tenant data access via forged ids in body | tenant data leak | **never trust body ids**; org/project/user derived only from the key; all queries filtered by resolved `organizationId` |
| Timing attack on key comparison | key guessing | compare **hashes** (constant-time); raw key never stored; lookup by `sha256(key)` |
| Clock skew between nodes affects expiry | inconsistent auth | use server UTC; expiry checks tolerate no client time; NTP on hosts |
| Missing/malformed `Authorization` header | ambiguous error | uniform `401 unauthorized`, no hint whether key exists |
| Very high-rate key lookups | Mongo hot read | Redis cache in front; negative-cache unknown keys briefly to blunt brute force |
| Concurrent use of one key from many apps | limits ambiguous | limits scoped to key/user/project/org independently; concurrency handled by atomic counters (§ratelimit) |

## §ratelimit — Rate limiting {#ratelimit}

| Case | Risk | Handling |
|------|------|----------|
| Two nodes increment the same counter concurrently | over/under counting | **atomic** Redis op (single `INCR`/Lua token-bucket); never read-modify-write in app code |
| Window boundary burst (2× at the edge) | limit bypass | token-bucket (smooth) or sliding-window-log for strict cases; document tradeoff per policy |
| Redis unavailable | limiter can't decide | **degradation policy** per config: `fail-open` (allow + alert) or `fail-closed` (reject); default fail-open for availability, fail-closed for hard-security tenants |
| Which scope wins (user vs project vs org) | inconsistent enforcement | evaluate **all** applicable scopes; reject if **any** exceeded; return the binding limit in headers |
| Token-based limits need token count before provider | can't pre-count exactly | pre-count via `countTokens` estimate; reconcile actual post-call; treat overage as soft for the in-flight request |
| Retry storms after `429` | thundering herd | `Retry-After` + jittered backoff guidance in SDK; optional idempotency to dedup |
| Counter key never expires | memory leak | every counter has `EXPIRE` = window; keys namespaced by period |
| Clock drift shifts windows | uneven windows | derive window from Redis server time, not app nodes |

## §budget — Budgets & spend caps {#budget}

| Case | Risk | Handling |
|------|------|----------|
| N concurrent requests each pass the cap check, together exceed it | overspend past hard cap | **reserve-then-settle**: atomically reserve the *estimated* cost before the call; settle to actual after; refund reservation on failure. Hard cap enforced on reserved+spent |
| Estimate ≠ actual cost | drift over/under budget | reserve estimate → settle actual (may release or add delta); alert if drift exceeds threshold |
| Provider call fails after reserve | phantom spend | reservation released on `request.failed`; failed requests cost 0 |
| Streaming request cost unknown until end | under-reserve | reserve on `max_tokens` upper bound; settle on stream close; cap enforced against the upper bound |
| Daily/monthly reset timezone | reset at wrong moment | budget window tied to org timezone (config); reset job idempotent; see §time |
| Redis flush loses spend counter | budget resets silently | Mongo is source of truth; counters reconciled on interval + at window rollover; on Redis loss, rehydrate from Mongo |
| Currency / FX for multi-currency providers | wrong totals | store money in **integer micro-units + currency** (§money); normalize to org billing currency at read time with a dated FX table |
| Soft vs hard cap semantics | surprise blocking | `onExceed: warn|block` explicit in policy; `warn` emits `budget.threshold` and continues; `block` returns `402` |
| Refund/credit adjustments | negative balances | adjustments are audited ledger entries, never in-place edits |

## §security — Security scanning & prompt injection {#security}

| Case | Risk | Handling |
|------|------|----------|
| False positive blocks legit prompt | broken UX | start policy `log`, tune with fixtures (precision/recall), promote to `redact`/`block` per category; per-project overrides |
| False negative (missed secret/PII) | data leak | layered detectors (regex + entropy + Luhn for cards + optional model); response-side scan option; log suspicious for review |
| Redaction breaks JSON / tool-call args | malformed provider request | redact with structure-aware masking (replace value, keep shape); validate request post-redaction; if unredactable safely → `block` |
| Injection hidden via unicode homoglyphs / zero-width / base64 | filter bypass | normalize (NFKC), strip zero-width, decode common encodings before matching; flag high-entropy blobs |
| Injection inside tool outputs / retrieved docs / images | indirect prompt injection | scan **all** message roles incl. `tool`; treat non-user content as untrusted; multimodal → scan extracted text, flag when un-scannable |
| Huge prompt (MBs) DoS on scanner | latency blowup / OOM | max-size guard [§storage]; stream-scan with early exit; cap regex backtracking (safe patterns, timeouts) |
| Credit-card false match (random 16 digits) | noise | Luhn check + context heuristics before flagging |
| Detector regex catastrophic backtracking | ReDoS | linear-time patterns only; per-detector timeout; fuzz tests |
| Policy says `block` but request already partially streamed | leak on response scan | response scanning buffers/chunks with a decision point before forwarding chunks that match; or block at first violation and truncate |
| Logging suspicious prompts stores the sensitive content itself | secondary leak | store **redacted** prompt + categories + hash; raw only in a restricted, short-retention store if enabled |

## §cache — Prompt caching {#cache}

| Case | Risk | Handling |
|------|------|----------|
| Non-deterministic params (`temperature>0`, `top_p`, seedless) | serving stale/incorrect answer | cache only when deterministic (temp==0 or explicit opt-in); include all sampling params in the key; bypass otherwise |
| Cross-tenant cache hit | data leak between orgs | key scoped by `org`/`project`/`global` per policy; default `project`; tenant id in key |
| PII in cached payload | leak + compliance | apply redaction before cache; cache scope respects data policy; erasure must purge cache (§compliance) |
| Cache stampede (many misses at once for hot key) | provider overload | single-flight lock per key (Redis `SETNX`), others await or bypass |
| Cache key collision | wrong response | key = `sha256` over normalized (sorted, volatile-stripped) request incl. model+provider+params |
| Streamed response caching | partial/incorrect cache | cache only complete streams (assemble on close); replay from cache as a synthetic stream |
| TTL vs correctness (model updated upstream) | stale answers | TTL per policy; include model version where available; manual purge endpoint; scope-level invalidation |
| Cache serves after policy/security change | policy bypass | security runs **before** cache lookup; on policy change, invalidate affected scope |
| Semantic cache false hit (similar ≠ same) | wrong answer served | conservative similarity threshold; opt-in per policy; optional "verify" mode; never default-on for high-stakes projects |
| Cache write failure | request should still succeed | cache store is best-effort; failures logged, never fail the response |

## §adapters — Provider adapters {#adapters}

| Case | Risk | Handling |
|------|------|----------|
| Provider omits token usage (esp. streaming) | wrong cost/metering | reconstruct via `countTokens`; mark `usage.estimated=true`; prefer provider-reported when present |
| Provider-specific error shapes | inconsistent client contract | each adapter maps to typed `ProviderError` (rate_limit/auth/overloaded/invalid_model/timeout/content_filter) |
| Idempotent retry double-charges provider | duplicate spend | retry only safe (non-streaming, no side effects) calls; pass provider idempotency key where supported; count one logical request |
| Timeout vs slow success | cut off a good response | per-provider timeout from config; distinguish connect vs read timeouts; stream keep-alive |
| Context-window overflow | provider `400` late | pre-check token estimate vs model context; return `invalid_request` early with guidance |
| Model deprecated/renamed upstream | broken requests | model catalog with aliases + deprecation flags; `/v1/models` reflects; clear error + suggested replacement |
| Non-UTF8 / invalid content | crash or garbling | validate/normalize encoding at ingress; reject malformed with `400` |
| Huge provider response | memory pressure | stream by default; size caps; truncate + flag if over policy |
| Provider changes wire format | silent breakage | conformance suite + recorded fixtures catch drift in CI; version-pin SDKs |
| Health-check flapping | alert noise / routing thrash | hysteresis (N consecutive results to flip) + cool-down before recovery |
| Local provider (Ollama/vLLM) down | hang | health-gated; fast-fail with `provider_unavailable` |
| Tool/function-calling schema differences | broken tool use | normalize tool schema in/out per adapter; conformance covers tool round-trip |

## §streaming — SSE streaming {#streaming}

| Case | Risk | Handling |
|------|------|----------|
| Client disconnects mid-stream | leaked upstream conn / lost accounting | detect `req.aborted`; abort upstream via `AbortSignal`; emit `request.failed{client_abort}` with partial usage |
| Error after first chunk sent | can't change HTTP status | send an SSE `error` event + terminate; status already `200`; record failure |
| Usage not in stream | no metering | sum tokens from deltas + reconstruct; finalize on `[DONE]` |
| Proxy/CDN buffers SSE | latency/no streaming | disable buffering headers (`X-Accel-Buffering: no`), flush per chunk, keep-alive comments |
| Backpressure (slow client) | memory growth | respect writable backpressure; drop/abort if buffer exceeds cap |
| Duplicate `[DONE]` / provider quirks | malformed stream | normalize terminator; idempotent close |

## §events — Event bus & workers {#events}

| Case | Risk | Handling |
|------|------|----------|
| At-least-once delivery → duplicate processing | double-counted usage/spend | **idempotent handlers** keyed by (`correlationId`,event); rollup upserts are idempotent |
| Poison message crashes consumer | stuck stream | try/catch per message, retry N with backoff, then **dead-letter** stream + alert |
| Ordering within a tenant | out-of-order rollups | partition stream by `organizationId`; per-partition ordering preserved |
| Worker crash mid-batch | lost work | consumer-group pending list re-delivers unacked; ack only after commit |
| Consumer lag builds | stale dashboards/alerts | lag metric + alert; scale consumers horizontally; backpressure never touches hot path |
| Replay for backfill | double effects | replays are idempotent by design; rollups rebuildable from stream |
| In-memory bus (MVP) loses events on crash | lost usage | acceptable only in MVP; document; Phase 4 moves to durable Redis Streams before scale |
| Event schema evolves | consumer breaks | versioned event payloads; consumers tolerate unknown fields (forward-compatible) |

## §accounting — Usage & cost accuracy {#accounting}

| Case | Risk | Handling |
|------|------|----------|
| Same request counted twice | inflated usage/cost | one writer (`usage-recorder`), idempotent by `correlationId` (unique index) |
| Cache hit cost | should be ~0 provider cost | cache-hit records `cacheHit=true`, provider cost 0, tokensSaved/costSaved tracked |
| Failed request cost | shouldn't bill provider tokens | failed → cost 0 (unless provider charged partial; then record actual) |
| Retried request | counted multiple times | one logical `RequestRecord` per client request; retries are internal |
| Rollup vs raw mismatch | dashboard disagrees with logs | rollups derived only from events; reconciliation job compares sums; alert on divergence |
| Floating-point money errors | cents drift | integer micro-units end to end (§money) |

## §money — Money & currency {#money}

| Case | Risk | Handling |
|------|------|----------|
| Float rounding accumulates | wrong totals | store as **integer micro-units** (1e-6 USD) + `currency`; round only at display |
| Multi-currency providers | mixed units | normalize to org billing currency using a dated FX table; keep original + normalized |
| Pricing table out of date | wrong cost | pricing versioned per adapter with `effectiveDate`; cost stamped with pricing version used |
| Sub-cent per-token prices | precision loss | micro-units give 6 decimals; compute in integers |

## §storage — Data & storage {#storage}

| Case | Risk | Handling |
|------|------|----------|
| Raw `requests` TTL expiry breaks history | lost analytics | rollups are permanent + derived before expiry; raw is a detail store, not the analytics source |
| Hot partition (one huge tenant) | Mongo hotspot | index on `{organizationId, createdAt}`; consider sharding by org; time-series/monthly collections |
| Oversized document (huge prompt/response) | 16MB Mongo limit | store payload sizes + refs; cap stored body; large bodies to object storage if retained |
| Mongo failover mid-write | partial write | writes idempotent (upsert by correlationId); retries safe; majority write concern for critical data |
| Redis eviction under memory pressure | lost cache/counters | cache is expendable (TTL); counters reconciled to Mongo; `maxmemory-policy` = `volatile-lru` so keyed-TTL data evicts first |
| Migration on large collections | downtime/locks | online migrations, batched, backward-compatible; expand-migrate-contract pattern |
| Multi-region data | consistency | Mongo global cluster or per-region with async replication; cache is region-local |

## §time — Time, timezones, scheduling {#time}

| Case | Risk | Handling |
|------|------|----------|
| Daily/monthly budget reset timezone | reset at wrong time | window bound to org timezone; store UTC + tz; reset job idempotent + catch-up on missed runs |
| DST transitions | double/skipped window | compute windows from tz-aware library; test across DST |
| Forecast across month boundary | wrong projection | run-rate uses elapsed vs remaining days in tz-correct month; guard divide-by-zero on day 1 |
| Clock skew across nodes | inconsistent ordering | rely on Redis/Mongo server time for counters and event timestamps, not app nodes |
| Backfill / late events | wrong-day attribution | attribute by event `occurredAt`, not processing time |

## §secrets — Secrets & credentials {#secrets}

| Case | Risk | Handling |
|------|------|----------|
| Raw API key stored | catastrophic leak | store salted `sha256` only; show prefix for UX; secret returned once on creation |
| Provider credential in Mongo/logs | provider key leak | store a **secret-manager reference**, resolve at call time; loggers redact known secret shapes |
| Secret in error message or trace | leak via observability | redaction middleware on logs/traces; deny-list of sensitive fields |
| Key rotation | downtime or stale creds | support multiple active provider keys; rotate without restart; invalidate caches on change |
| `.env` committed | leak | `.env` gitignored; `.env.example` only; secret scanning in CI |

## §config — Configuration {#config}

| Case | Risk | Handling |
|------|------|----------|
| Invalid/missing config | runtime crash later | schema-validate at **boot**; fail fast with a precise message; never start half-configured |
| Provider enabled without credential | request-time failure | validate provider config completeness at boot/enable; mark unhealthy with clear reason |
| Feature flag mid-rollout | inconsistent behavior | flags are typed config; default safe (off); documented |
| Env-specific overrides drift | prod surprises | layered config (defaults ← env ← secrets) with a single resolved, logged (redacted) snapshot |

## §billing — Provider billing integration {#billing}

| Case | Risk | Handling |
|------|------|----------|
| Provider has no billing API | feature gap | `getBilling?` optional; UI shows "not available" gracefully |
| Billing API rate-limited/slow | dashboard hang | cached with TTL; fetched by worker, not on request path; stale-while-revalidate |
| Balance currency differs | wrong display | normalize via FX (§money); show original + normalized |
| Low-credit threshold noisy | alert spam | throttle + only on downward crossing |

## §routing — Provider routing (Phase 5) {#routing}

| Case | Risk | Handling |
|------|------|----------|
| All providers for a model down | total failure | fail with `provider_unavailable` after exhausting fallbacks; alert |
| Fallback loop | infinite retry | ordered fallback list, each tried once, global attempt cap + deadline |
| Cheapest vs fastest tie / stale metrics | flappy routing | tie-breakers + smoothed (EWMA) health metrics + hysteresis |
| Canary/weighted split non-deterministic per user | inconsistent experience | sticky assignment by hashed key/user for the window |
| Fallback to a provider without the requested model | wrong output | fallback candidates validated to support the model + capabilities |
| Routing hides cost surprises | budget shock | routing decisions logged on `RequestRecord`; cost attributed to actual provider used |

## §tenancy — Multi-tenant isolation {#tenancy}

| Case | Risk | Handling |
|------|------|----------|
| Noisy neighbor exhausts shared Redis/Mongo | cross-tenant slowdown | per-tenant rate/quota; stream partitioned by org; monitor per-tenant usage |
| One tenant's config change affects another | blast radius | all config/policy scoped by org; no global mutable shared state on hot path |
| Data leak across tenants in queries | compliance breach | repository layer **enforces** `organizationId` filter; tests assert no query without tenant scope |
| Per-tenant pipeline differences | complexity/bugs | pipeline assembled from effective policy; covered by per-tenant integration tests |

## §compliance — Compliance & data lifecycle (Phase 5) {#compliance}

| Case | Risk | Handling |
|------|------|----------|
| Right-to-erasure (GDPR) | must delete a user's data everywhere | erasure job purges raw `requests`, cache payloads, vector entries, and re-derives rollups (aggregates anonymized/retained) |
| Data retention policy | over-retention risk | configurable TTL per data class; documented defaults; enforced by TTL indexes + jobs |
| Audit immutability | tampering | `auditLogs` append-only; optional hash-chain / WORM export for SOC2 |
| PII residency | region rules | region-pinned deployment option; cache region-local; no PII in URLs/query strings |
| Export for chargeback/audit | manual/error-prone | signed, dated exports from rollups + audit; documented schema |

---

## Cross-cutting hardening checklist

- [ ] Every external input validated + size-capped at ingress.
- [ ] Every failure mode returns the typed error envelope with a correlation id.
- [ ] Every counter/spend op is atomic and idempotent.
- [ ] Every cache/queue entry has a TTL or an eviction/DLQ policy.
- [ ] Every secret is hashed or a reference; loggers redact.
- [ ] Every query is tenant-scoped; no global mutable hot-path state.
- [ ] Every async consumer is idempotent and dead-letters poison input.
- [ ] Every money value is an integer micro-unit with currency.
- [ ] Every new failure mode has a test before merge.

These map directly to the [production-readiness](17-production-readiness.md) gates.
