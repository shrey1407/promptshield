# 15. End-to-End Development Plan

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

This is the **build plan** — the ordered, dependency-aware way to construct PromptShield from
an empty repo to an enterprise-grade platform. The [roadmap](13-roadmap.md) says *what* ships
in each phase and *why*; this document says *how to build it*, *in what order*, *what "done"
means*, and *which edge cases and production concerns each phase must close*.

- Edge cases referenced as **[EC-§x]** are cataloged in [edge cases](16-edge-cases.md).
- Production concerns referenced as **[PR-§x]** are in [production readiness](17-production-readiness.md).

## 15.1 Build philosophy

| Principle | Meaning for this project |
|-----------|--------------------------|
| **Walking skeleton first** | Phase 0 = one request end-to-end through every layer (thin), not one layer fully built. |
| **Vertical slices** | Ship a feature through domain→infra→API→UI, not horizontal layers in isolation. |
| **Contract-first** | Define ports + DTOs + OpenAPI before implementations; generate SDK/types from them. |
| **Test pyramid + conformance** | Many unit tests on services (port fakes), a shared adapter-conformance suite, few integration tests. |
| **Trunk-based + feature flags** | Merge small; hide unfinished work behind config flags; `main` always deployable. |
| **Everything measurable** | No feature is "done" until it emits events, metrics, and appears in a dashboard/log. |
| **Fail safe, explicit** | Every new failure mode has a defined behavior + test before the feature merges. |
| **Additive over rewrite** | Later phases add adapters/strategies/subscribers behind stable ports. |

**Definition of Done (applies to every work item):** code + unit tests + (adapter items:
conformance) + docs updated + events/metrics emitted + error paths handled + no secret in
logs + feature flag if incomplete + CI green.

## 15.2 Phase overview & sequencing

```mermaid
flowchart LR
    F[Phase F<br/>Foundations] --> P0[Phase 0<br/>Walking skeleton]
    P0 --> P1[Phase 1<br/>Providers + policy]
    P1 --> P2[Phase 2<br/>Dashboard + cost]
    P1 --> P3[Phase 3<br/>Security + budgets + alerts]
    P2 --> P3
    P3 --> P4[Phase 4<br/>Health + RBAC + hardening]
    P4 --> P5[Phase 5<br/>Enterprise: routing + HA]
    P5 --> P6[Phase 6<br/>AI-native features]
```

Phases 2 and 3 can run partly in parallel once Phase 1 lands (dashboard team vs
governance team). Everything else is a hard dependency chain. Version mapping:
F+0→`v0.1`, 1→`v0.2`, 2→`v0.3`, 3→`v0.4`, 4→`v0.5`, 5→`v1.0`, 6→`v1.x`.

**Sizing legend:** S ≈ ≤2 days, M ≈ ≤1 week, L ≈ ≤2 weeks, XL ≈ >2 weeks (should be split).

---

## Phase F — Foundations (the base every phase reuses)

**Objective:** repo, tooling, and the cross-cutting primitives so feature work never
re-solves plumbing. Build once, depend on forever.

| ID | Work item | Depends on | Size |
|----|-----------|-----------|------|
| F1 | pnpm monorepo + `turbo`/`nx` + `tsconfig.base` + ESLint/Prettier + `.editorconfig` | — | S |
| F2 | `packages/core` skeleton: entity/value-object/**port** stubs, domain **error taxonomy**, event-name enum | F1 | M |
| F3 | Typed **config** loader (`config/schema.ts`, zod) — validated at boot, per-env, `.env.example` [PR-§config] | F1 | S |
| F4 | **DI container / composition root** pattern + `RequestContext` type | F2 | M |
| F5 | **Observability baseline**: structured logger (correlation id, **redaction**), metrics registry, OpenTelemetry tracing hooks [PR-§obs] | F3,F4 | M |
| F6 | **Repository port** + `InMemoryRepository` + Mongo client wrapper + migration runner scaffold | F2 | M |
| F7 | **CacheStore** + **EventBus** ports with in-memory impls (for tests) | F2 | S |
| F8 | **Test harness**: unit runner, port fakes, integration via testcontainers (Mongo/Redis), **adapter conformance suite skeleton** | F2,F6,F7 | L |
| F9 | CI: typecheck/lint/test/build (turbo-affected), CodeQL, dependency scan; PR/issue templates, CODEOWNERS | F1,F8 | M |
| F10 | docker-compose (mongo+redis) + `seed`/`migrate` scripts + `pnpm dev` | F1,F3 | S |

**Edge cases closed:** invalid config fails at boot not runtime [EC-§config]; logger never
prints secrets [EC-§secrets].
**Exit:** `pnpm dev` boots an empty gateway with health check, config validation, structured
logs, and a green CI running the (empty) conformance suite.

---

## Phase 0 — Walking skeleton (MVP)

**Objective:** one real request flows client → gateway → provider → normalized response →
logged, across all four clean-architecture layers.

| ID | Work item | Depends on | Size |
|----|-----------|-----------|------|
| P0.1 | Entities: `Organization/Project/User/ApiKey/RequestRecord` + Mongo repos | F6 | M |
| P0.2 | `AuthStrategy` (static API key): hash lookup, resolve tenancy, **Redis-cached** with invalidation [EC-§auth] | P0.1,F7 | M |
| P0.3 | Middleware pipeline builder + `request-context`, `authenticate`, `authorize`, `error-handler` | F4,P0.2 | M |
| P0.4 | `ProviderAdapter` port finalized + `BaseAdapter` (retry/timeout/error-map/**circuit breaker**) | F2 | M |
| P0.5 | **OpenAI** adapter (chat, countTokens, estimateCost, listModels, healthCheck) + conformance | P0.4 | M |
| P0.6 | **Anthropic** adapter (distinct wire format → proves abstraction) + conformance | P0.4 | M |
| P0.7 | `ChatService`: normalize → route(explicit) → call → normalize → cost → emit events | P0.3,P0.5 | M |
| P0.8 | `POST /v1/chat` controller + DTO validation + error envelope | P0.7 | S |
| P0.9 | Exact Redis cache (basic) + `cache-lookup`/`cache-store` middleware | F7,P0.7 | M |
| P0.10 | In-memory EventBus + `usage-recorder` worker → `requests` | F7,P0.1 | M |
| P0.11 | Cost estimation from pricing tables; `Cost` as **integer micro-units** [EC-§money] | P0.5,P0.6 | S |
| P0.12 | Seed CLI (org/project/key) + `X-PromptShield-Correlation-Id` everywhere | P0.1 | S |

**Build order:** P0.1→P0.2→P0.3 (auth path) ‖ P0.4→P0.5→P0.6 (adapters) → P0.7→P0.8 (chat)
→ P0.9/P0.10/P0.11 (cache/usage/cost).
**Edge cases closed:** revoked-key-still-cached, expired key [EC-§auth]; unknown
provider/model [EC-§adapters]; provider timeout/5xx mapping [EC-§adapters]; money rounding
[EC-§money]; missing usage on response → reconstruct via `countTokens` [EC-§adapters].
**Production concerns:** added-latency budget instrumented [PR-§slo]; circuit breaker per
provider [PR-§resilience]; correlation id tracing [PR-§obs].
**Testing gate:** unit (services w/ fakes) + OpenAI & Anthropic pass conformance + one
integration test (real Mongo/Redis) for the full chat path.
**Exit / acceptance:** `curl POST /v1/chat` against both providers returns a normalized
response with usage + cost; a `RequestRecord` is written async; cache hit on identical
request; all failures return the typed error envelope with a correlation id.
**Risks:** provider SDK drift → pin versions, wrap in adapter; token-count accuracy → use
provider usage when present, estimator only as fallback.

---

## Phase 1 — Multi-provider + core policy

**Objective:** all 10 providers reachable through one contract, with streaming, real rate
limiting, and cache policies.

| ID | Work item | Depends on | Size |
|----|-----------|-----------|------|
| P1.1 | `BaseHttpProvider` for OpenAI-compatible APIs | P0.4 | M |
| P1.2 | Adapters: DeepSeek, Groq, Fireworks, Together, OpenRouter, vLLM (via P1.1) | P1.1 | L |
| P1.3 | Adapters: **Gemini** (distinct schema), **Ollama** (local, no billing) | P0.4 | M |
| P1.4 | **Streaming (SSE)**: `stream()` in adapters + streaming controller + usage summation [EC-§streaming] | P0.7 | L |
| P1.5 | `RateLimiter` port + **Redis token-bucket** (atomic Lua), per user/project/org scopes [EC-§ratelimit] | F7 | M |
| P1.6 | `rate-limit` middleware + `X-RateLimit-*` headers + `ratelimit.exceeded` event | P1.5 | S |
| P1.7 | Effective-policy resolution (org←project←key) + Redis policy cache + invalidation | P0.2 | M |
| P1.8 | Cache **TTL policies**, scope (org/project/global), `cacheEntries` metadata, hit analytics [EC-§cache] | P0.9 | M |
| P1.9 | `/v1/models`, `/v1/providers`, `/v1/embeddings` | P1.2 | M |
| P1.10 | Client **SDK** v0 generated from shared DTOs + examples (node/python/curl) | P0.8 | M |
| P1.11 | Provider **credential** handling via secret-manager ref (not raw) [EC-§secrets] | P0.5 | M |

**Edge cases closed:** streaming client disconnect / mid-stream error / usage accounting
[EC-§streaming]; rate-limit window boundary + Redis-down fallback [EC-§ratelimit]; cache
determinism (temperature>0 → bypass) + cross-tenant scope [EC-§cache]; provider
rate-limit/overloaded mapping + idempotent retry double-charge [EC-§adapters].
**Production concerns:** Redis as a dependency → degradation policy [PR-§resilience];
per-provider connection pooling [PR-§scaling].
**Testing gate:** every adapter passes conformance (incl. streaming chunk shape); rate-limit
concurrency test; cache determinism test.
**Exit:** any of 10 providers callable (stream + non-stream) under enforced rate limits and
cache policies; SDK installable; `/v1/providers` shows capability matrix.
**Risks:** provider quirks (usage fields, tool formats) → conformance suite is the gate;
local providers (Ollama/vLLM) reachability → health-gated, clear errors.

---

## Phase 2 — Dashboard + cost analytics

**Objective:** decision-makers see usage and spend, sliced every way, fast at any volume.

| ID | Work item | Depends on | Size |
|----|-----------|-----------|------|
| P2.1 | `aggregator` worker → `costRollups` (day/month × provider/project/user/model) [EC-§accounting] | P0.10 | L |
| P2.2 | Control-plane analytics API (`/api/analytics/*`) with filters + cursor pagination | P2.1 | M |
| P2.3 | **Forecast** month-end spend (run-rate + trend) [EC-§time] | P2.1 | M |
| P2.4 | Dashboard shell: routing, auth, layout, design system (Tailwind), TanStack Query | F1 | M |
| P2.5 | Pages: Overview, Usage, Cost (Recharts), Logs explorer, Settings | P2.2,P2.4 | L |
| P2.6 | Top-expensive prompts/teams, avg/p95 latency, token consumption panels | P2.2 | M |
| P2.7 | Log explorer over `requests` (cursor pagination, filters, correlation-id drill-in) | P2.2 | M |

**Edge cases closed:** rollup idempotency under at-least-once events (no double count)
[EC-§accounting]; cache-hit cost=0 vs provider cost; failed-request cost=0; timezone/month
boundary for daily/monthly + forecast [EC-§time]; raw-row TTL expiry must not break historic
rollups [EC-§storage].
**Production concerns:** dashboards read rollups only (never scan raw) [PR-§scaling]; query
timeouts + clamping to retention window.
**Testing gate:** aggregator replay test (same events twice → same totals); analytics API
contract tests; forecast math unit tests across month boundaries/timezones.
**Exit:** a manager filters cost by any dimension and date range; forecast shown; logs
searchable to a single request by correlation id.
**Risks:** aggregation correctness → idempotent upserts keyed by (correlationId, rollupKey);
big date ranges → pre-aggregated + capped.

---

## Phase 3 — Security, budgets, alerts, audit

**Objective:** governance is enforceable and observable; nothing sensitive leaks silently;
spend can be capped.

| ID | Work item | Depends on | Size |
|----|-----------|-----------|------|
| P3.1 | `Detector` port + registry; regex/entropy detectors: email, phone, credit card (Luhn), API keys, JWT, password, secrets [EC-§security] | F2 | L |
| P3.2 | `security-scan` middleware + policy actions `log`/`redact`/`block`; response-side scan option | P3.1,P1.7 | M |
| P3.3 | Prompt-**injection** heuristics (instruction-override patterns, delimiter attacks, unicode/obfuscation) [EC-§security] | P3.1 | L |
| P3.4 | `BudgetService`: pre-flight estimate guard + post-flight increment; Redis counters + Mongo reconcile [EC-§budget] | P1.7 | L |
| P3.5 | `budget-guard` middleware; soft (`warn`) vs hard (`block`); `budget.threshold`/`exceeded` | P3.4 | M |
| P3.6 | Alert engine: rules eval over event stream, dedup + throttle, `alerts` lifecycle | P0.10 | L |
| P3.7 | `AlertChannel` port + Slack/email/webhook channels + dispatcher worker | P3.6 | M |
| P3.8 | Audit: `audit.action` events + `audit-recorder` + append-only `auditLogs` + UI | P0.10 | M |
| P3.9 | Dashboard: Security feed, Budgets, Alerts, Audit sections | P2.5,P3.* | L |

**Edge cases closed:** concurrent requests overshooting a budget cap (atomic reserve/settle)
[EC-§budget]; estimate-vs-actual drift + refund on provider failure + streaming partial cost
[EC-§budget]; redaction that breaks JSON/tool args; injection inside tool outputs/multimodal;
detector performance on huge prompts; false-positive tuning [EC-§security]; alert storm →
throttle/dedup [EC-§events]; audit immutability [PR-§security].
**Production concerns:** security scan stays within latency budget [PR-§slo]; budget
counters survive Redis flush via reconciliation [PR-§data]; audit log tamper-evidence.
**Testing gate:** injection/PII detector precision/recall fixtures; concurrent-budget race
test (N parallel requests, cap respected within tolerance); alert dedup test.
**Exit:** a prompt with a credit card is blocked/redacted per policy and surfaced; a project
hitting its monthly cap is stopped/warned; Slack alert fires once (not N times); every admin
action is in the audit log.
**Risks:** detector accuracy → start `log`-only, tune, then `block`; budget precision under
concurrency → reserve-then-settle pattern documented in [EC-§budget].

---

## Phase 4 — Provider health, billing, RBAC, hardening

**Objective:** production-ready for a single org at scale; providers monitored; access
controlled.

| ID | Work item | Depends on | Size |
|----|-----------|-----------|------|
| P4.1 | `health-prober` worker + `healthCheck` calls + `providerHealth` snapshots + `provider.health.changed` | P0.5 | M |
| P4.2 | Circuit-breaker state feeds health; degraded/down flip → alert | P0.4,P4.1 | M |
| P4.3 | Provider comparison dashboard (latency/availability/error/success/rate-limit) | P4.1,P2.5 | M |
| P4.4 | Optional **billing** clients (`getBilling?`) where vendors expose it + low-credit alerts [EC-§billing] | P3.7 | M |
| P4.5 | **RBAC**: roles (owner/admin/member/viewer) enforced across `/api/*` + UI + audit of changes | P0.2 | L |
| P4.6 | **Redis Streams EventBus** (durable, consumer groups, DLQ) replacing in-memory [EC-§events] | F7 | L |
| P4.7 | Separate **worker deployments**; graceful shutdown/drain [PR-§deploy] | P4.6 | M |
| P4.8 | Secret-manager integration (Vault/cloud KMS) for provider creds + key rotation [PR-§security] | P1.11 | M |
| P4.9 | Hardening pass: input limits, DoS protections, security headers, rate-limit on `/api/*` [PR-§security] | — | M |

**Edge cases closed:** at-least-once dup + poison message + DLQ + replay idempotency
[EC-§events]; provider billing API missing/lagging (optional, cached) [EC-§billing]; health
flap dampening (hysteresis) [EC-§adapters]; worker crash mid-batch [EC-§events].
**Production concerns:** durable event delivery, worker autoscaling, DLQ runbook
[PR-§runbooks]; secret rotation with zero downtime [PR-§security]; graceful shutdown.
**Testing gate:** kill-a-worker chaos test (no lost usage); RBAC matrix tests; DLQ + replay
test.
**Exit:** provider outage shows on dashboard + alerts + (breaker) protects the gateway; roles
enforced; events durable across restarts; secrets never in Mongo/logs.
**Risks:** event-bus migration → dual-run + verify counts before cutover; RBAC gaps →
default-deny + tests per route.

---

## Phase 5 — Enterprise (routing, semantic cache, HA)

**Objective:** multi-team, multi-region, compliance-friendly.

| ID | Work item | Depends on | Size |
|----|-----------|-----------|------|
| P5.1 | `RoutingStrategy` port + strategies: `cheapest`, `fastest`, `fallback`, `weighted`, `canary`, `load-balance` [EC-§routing] | P4.1 | XL→split |
| P5.2 | Retry policies + multi-key rotation per provider + provider load balancing | P5.1 | L |
| P5.3 | **Semantic cache**: `CacheStore` over embeddings + vector store; similarity threshold, correctness guards [EC-§cache] | P1.8 | XL→split |
| P5.4 | HA: Helm chart, HPA, **data-plane / control-plane split**, multi-region Redis strategy [PR-§scaling] | P4.7 | L |
| P5.5 | Response compression; per-tenant pipelines; request/response size governance | P0.3 | M |
| P5.6 | **SSO/OIDC + SCIM** provisioning; org-level SSO enforcement | P4.5 | L |
| P5.7 | Usage-based chargeback/export; SOC2-oriented audit export; PII deletion (right-to-erasure) [PR-§compliance] | P3.8 | L |
| P5.8 | DR: backup/restore runbooks, RPO/RTO targets, region failover [PR-§dr] | P5.4 | L |

**Edge cases closed:** routing fallback loops / all-providers-down / cost-vs-latency ties
[EC-§routing]; semantic cache false-hit risk (threshold + optional verify) + PII in vector
store [EC-§cache]; multi-region cache consistency [EC-§storage]; right-to-erasure across raw
+ rollups + cache + vectors [EC-§compliance].
**Production concerns:** HA topology, autoscaling both planes, multi-region latency, DR
drills, compliance exports [PR-§*].
**Testing gate:** routing decision tests (cost/latency/fallback); semantic-cache
precision harness; failover game-day; erasure verification test.
**Exit:** cheapest/fastest/fallback routing live; semantic cache with measured
precision; Helm-deployed HA; SSO; DR runbook executed once.
**Risks:** semantic-cache correctness (serving a wrong-but-similar answer) → conservative
threshold, opt-in per policy, verify mode; routing complexity → strategies isolated + flagged.

---

## Phase 6 — AI-native features (all additive)

**Objective:** differentiation, each attaching at an existing port or as an event subscriber.

| ID | Work item | Attaches via | Size |
|----|-----------|--------------|------|
| P6.1 | Prompt optimization (rewrite/compress) | middleware + strategy | L |
| P6.2 | AI-powered security analysis | model-based `Detector` | M |
| P6.3 | LLM evaluation / benchmarking + provider scorecards | event subscriber + jobs | L |
| P6.4 | Prompt versioning + A/B testing | prompt registry + routing split + metrics | L |
| P6.5 | Model benchmarking (scheduled) | jobs over adapters → health/quality | M |
| P6.6 | Workflow orchestration (multi-step, policy per step) | new module over ChatService | XL→split |

**Edge cases closed:** A/B split determinism + assignment stickiness; eval cost control;
optimization must not change semantics beyond policy [EC-§security]; benchmark rate-limits
against providers.
**Exit:** each feature is flag-gated, measured, and documented as an extension so the
community can add more.

---

## 15.3 Cross-cutting workstreams (run continuously)

| Workstream | Every phase does |
|------------|------------------|
| **Docs & ADRs** | new decision → ADR; new extension point → guide; update `docs/ARCHITECTURE.md`. |
| **Testing** | maintain pyramid; conformance grows with each adapter; add chaos tests from P4. |
| **Observability** | every feature emits metrics + events + a dashboard tile [PR-§obs]. |
| **Security** | threat-model each phase; dependency + CodeQL scans; secret hygiene [PR-§security]. |
| **Performance** | guard the added-latency budget; load test before each release [PR-§slo]. |
| **DX / OSS** | keep `good-first-issue` provider tasks stocked; provider matrix current. |

## 15.4 Team topology (suggested)

- **Core/Platform** — ports, DI, pipeline, event bus, config, observability (F, P0, P4.6).
- **Providers** — adapters + conformance (P0.5–6, P1.2–3, P5.2). Highest community leverage.
- **Governance** — security, budgets, rate limit, alerts, audit, RBAC (P1.5, P3, P4.5).
- **Data/Analytics** — repos, rollups, forecast, health (P2, P4.1).
- **Frontend** — dashboard + SDK (P2, P3.9, P4.3).
- **SRE/Enterprise** — HA, Helm, DR, SSO, compliance (P4.7, P5).

Phases 2 & 3 parallelize across Frontend/Data vs Governance after Phase 1.

## 15.5 Master dependency graph

```mermaid
graph TD
    F --> P0.1 & P0.4
    P0.1 --> P0.2 --> P0.3 --> P0.7
    P0.4 --> P0.5 & P0.6 --> P0.7 --> P0.8
    P0.7 --> P0.9 & P0.10 & P0.11
    P0.4 --> P1.1 --> P1.2
    P0.7 --> P1.4
    P0.10 --> P2.1 --> P2.2 --> P2.5
    P1.7 --> P3.4 --> P3.5
    P3.1 --> P3.2 & P3.3
    P0.10 --> P3.6 --> P3.7
    P0.5 --> P4.1 --> P4.2 & P4.3
    P4.6 --> P4.7 --> P5.4
    P4.1 --> P5.1 --> P5.2
    P1.8 --> P5.3
    P4.5 --> P5.6
    P5.4 --> P5.8
```

## 15.6 Release gates (go/no-go per version)

Every version tag must pass: CI green · conformance suite (all adapters) · integration suite
· load test within latency SLO [PR-§slo] · security scan clean · migrations forward+rollback
tested · dashboards reflect new signals · docs/ADRs updated · **readiness checklist**
([PR-§checklist]) reviewed. No feature ships behind an unhandled failure mode — the
[edge-case catalog](16-edge-cases.md) entry must be closed and tested first.
