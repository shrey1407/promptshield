# Architecture Overview

A developer's map of the whole system as it's **built today**. The numbered docs
([01](01-high-level-architecture.md)–[17](17-production-readiness.md)) are the original,
pre-implementation design; where they differ from this page or the code, this page and the code win.

---

## One screen

```
   Your apps                    PromptShield Gateway                     Providers
┌───────────────┐   /v1/*   ┌──────────────────────────────────┐   ┌──────────────────┐
│ web · backend │ ────────▶ │  auth → rate-limit → security →   │──▶│ OpenAI Anthropic │
│ bots · tools  │  psk_ key │  cache → budget → route → forward │   │ Gemini DeepSeek  │
└───────────────┘           │        → meter → audit            │   │ Groq … Ollama    │
                            └───────────────┬──────────────────┘   └──────────────────┘
   Dashboard (humans)                       │ events
   login → /api/*  ◀──── analytics ─────────┴── workers: usage · rollups · alerts · audit
```

Two planes: the **data plane** (`/v1/*`, apps, `psk_` keys) and the **control plane** (`/api/*`,
dashboard, session JWT).

## Monorepo layout

pnpm workspace — `apps/*` + `packages/*`:

| Package | Role |
|---|---|
| `apps/gateway` | The Express server: HTTP interface, services, infrastructure, workers, DI container. |
| `apps/dashboard` | React control plane (Vite + Tailwind + TanStack Query + Recharts). |
| `packages/core` | Domain: entities, value objects, **ports** (interfaces), policy, events, errors. No I/O. |
| `packages/providers` | `ProviderAdapter` implementations + registry (OpenAI-compatible engine, Gemini/Anthropic mappers, catalog). |
| `packages/shared` | Cross-cutting constants (version, header names). |
| `packages/sdk` | Typed client. |

## Clean architecture (dependencies point inward)

```
interface  (Express controllers, routes, middleware)   apps/gateway/src/http
    │  depends on
application (use-case services)                          apps/gateway/src/services
    │  depends on
domain     (entities + ports)                            packages/core
    ▲  implemented by
infrastructure (Mongo/Redis/adapters/sidecar clients)   apps/gateway/src/infrastructure
```

Nothing in `domain` imports infrastructure. Concrete implementations satisfy **ports** (interfaces in
`packages/core/src/ports.ts`) and are wired in exactly one place: the **DI container**
([`apps/gateway/src/container.ts`](../apps/gateway/src/container.ts)). Swapping Mongo↔memory,
Redis↔in-proc, or a real↔mock provider is a container decision, not a code change elsewhere.

## Request lifecycle (data plane)

A `POST /v1/chat*` (or `/v1/messages`) request flows through:

1. **request-context** — assigns `correlationId`, start time.
2. **authenticate** — resolves the credential (`Authorization: Bearer` or `x-api-key`; a `psk_` key or
   a session JWT) to a principal (`org → project → key → user`, role, scopes, provider allowlist).
3. **rate-limit** — token bucket per API key; resolves the effective **policy** into `res.locals`.
4. **ChatService** takes over and, in order:
   - **security scan** — detect → redact or block per policy mode (an injection blocks under `redact`
     and `block`; `log` only records). One choke point, so native, OpenAI-compat, Anthropic-compat,
     template-rendered, and workflow prompts are all covered.
   - **cache** — exact-match (then optional semantic) lookup for deterministic, non-streamed requests.
   - **route** — order candidate `(provider, model)` targets by strategy, dropping any outside the
     key's provider allowlist.
   - **budget** — reserve the estimated cost, settle with the actual (bounds concurrent overspend). A
     model without catalog pricing fails closed under a blocking budget.
   - **forward** — try each candidate with retry + fallback; normalize the response.
   - **cost** — integer **micro-units** from the model's pricing.
   - **cache store** + **emit** `request.completed` (or `request.failed`).

Security blocks and rate-limit rejections short-circuit with the right status and are recorded as
security / rate-limit events, **not** in the request log. Budget denials and provider/routing failures
are recorded in the request log as failed requests, so they show on the Logs page.

**Streaming** follows the same path minus the cache. A candidate that fails before the first token
falls back to the next one, and a failure at that point returns a normal HTTP error; after the first
token the response is committed. A client disconnect aborts the upstream call and meters the partial
usage; the provider's real finish reason (e.g. `length`) is passed through.

## Subsystems

| Subsystem | What it does | Key code |
|---|---|---|
| **Providers** | One `ProviderAdapter` per vendor behind a registry; a shared OpenAI-compatible engine (catalog-driven) + Gemini/Anthropic mappers. A per-provider circuit breaker counts only server-side failures (5xx, timeouts, network), never a caller's 4xx. | `packages/providers` |
| **Security** | Regex/checksum detectors + optional sidecars (injection classifier, NER PII, Gitleaks), cross-layer fusion, adaptive thresholds. | `services/security*.ts`, `infrastructure/security` |
| **Budgets** | Reserve→settle spend counters on chat and embeddings; threshold/exceeded events; unknown-priced models flagged `pricingUnknown`. | `services/budget.service.ts` |
| **Routing** | Strategy registry (explicit/cheapest/fastest/fallback/balanced), health + price aware; the key's allowlist applies to every candidate and workflow step. | `services/routing.service.ts` |
| **Caching** | Exact + semantic prompt cache; hit analytics. | `services/cache-key.ts`, `infrastructure/cache` |
| **Analytics** | `requests` (write model) → `costRollups` (read model) via the aggregator worker; overview/usage/cost/latency/forecast APIs. | `services/analytics.service.ts`, `workers/aggregator.ts` |
| **Governance** | Budgets, alerts (dedup + throttle → channels; org alerts plus global provider-health/low-credit alerts), audit log, security events + feedback. | `http/controllers/governance.controller.ts`, `workers/alert-engine.ts` |
| **Health/Billing** | Provider health probes (`healthy`/`degraded`/`down`, or `unconfigured` when a required key is missing — no alert); provider/service balance monitoring. | `workers/monitor.ts`, `services/billing.service.ts` |
| **Auth** | `psk_` API keys (apps) + dashboard session JWTs (humans); composable strategies; RBAC; login throttled per IP and per account. | `infrastructure/auth`, `services/auth.service.ts`, `http/middleware/hardening.ts` |
| **AI-native** | Prompt templates + A/B, workflows, eval scorecards, prompt analyzer/optimizer. | `services/{template,workflow,eval}.service.ts`, `services/prompt-*.ts` |

## Data model

- **System of record (Mongo or memory):** `organizations`, `projects`, `users`, `apiKeys`,
  `requests`, `policies`, `budgets`, `alerts`, `auditLogs`, `providerHealth`, `securityEvents`,
  `securityThresholds`, `cacheEntries`.
- **Read model:** `costRollups` (day + month × provider/project/user/model), maintained idempotently
  by the aggregator so at-least-once event delivery can't double-count.
- **Hot state (Redis or memory):** prompt-cache payloads, rate-limit buckets, budget spend counters.
- **Money:** integer **micro-units** end-to-end; converted only for display.

## Events & workers

Side effects are decoupled via an **event bus** (in-proc, or durable Redis Streams). Producers emit
`request.completed/failed`, `security.violation`, `budget.*`, `cache.*`, `provider.health.changed`,
`audit.action`, `alert.triggered`. Workers (usage-recorder, aggregator, alert-engine/dispatcher,
audit-recorder, security-recorder, monitor) consume them. With `EVENT_BUS=redis` you can run HTTP and
workers as separate processes (`ROLE=gateway` / `ROLE=worker`) sharing Mongo.

## Extension points (registries)

Add capability without touching core — register into a registry:

- **Provider** — an OpenAI-compatible API is one entry in `packages/providers/src/catalog.ts`; anything
  else extends `BaseAdapter` and registers in `registerBuiltInProviders`.
- **Detector** — implement `Detector`, register it in `registerBuiltInDetectors`.
- **Cache backend**, **alert channel**, **auth strategy**, **routing strategy** — same pattern.

Step-by-step recipes are in [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## Deployment topologies

| Topology | What runs | How |
|---|---|---|
| **Local / demo** | One process, all in-memory, zero infra. | `pnpm dev` |
| **Single host** | Separate gateway (`ROLE=gateway`) and worker (`ROLE=worker`) containers, the dashboard (nginx), the three security sidecars, Mongo, and Redis. One gateway container owns port 8080; scale it behind a load balancer. | [`docker/docker-compose.prod.yml`](../docker/docker-compose.prod.yml) |
| **Kubernetes** | Gateway + worker Deployments with HPAs, the dashboard, an Ingress; sidecars opt-in. MongoDB and Redis are **not** bundled — install them separately and set `config.MONGO_URI` / `config.REDIS_URL`. | [`deploy/helm/promptshield`](../deploy/helm/promptshield) |

Images: CI publishes `ghcr.io/shrey1407/gateway` and `ghcr.io/shrey1407/dashboard` on `v*` tags. The
sidecar images (`docker/injection-guard`, `docker/pii-guard`, `docker/secrets-guard`) are built and
pushed by the operator. The dashboard's nginx proxies `/api` + `/v1` to `GATEWAY_UPSTREAM`
(default `http://gateway:8080`; the chart sets `http://<release>-gateway:8080`).

See the [Environment Reference](ENVIRONMENT.md) for every switch and the
[DR runbook](guides/runbooks/dr.md) for backup and restore.
