# Architecture Overview

A developer's map of the whole system as it's **built today**. For deeper dives see
[High-level architecture](01-high-level-architecture.md), [Core modules](03-core-modules.md),
[Request lifecycle](04-request-lifecycle.md), [Database design](05-database-design.md),
[Middleware pipeline](08-middleware-pipeline.md), [Event flow](09-event-flow.md), and the
[Plugin system](12-plugin-system.md).

---

## One screen

```
   Your apps                    PromptShield Gateway                     Providers
┌───────────────┐   /v1/*   ┌──────────────────────────────────┐   ┌──────────────────┐
│ web · backend │ ────────▶ │  auth → rate-limit → security →   │──▶│ OpenAI Anthropic │
│ bots · tools  │  psk_ key │  budget → cache → route → forward │   │ Gemini DeepSeek  │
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
| `packages/shared` | Cross-cutting constants/utilities (e.g. version). |
| `packages/sdk` | Typed client + examples. |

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

A `POST /v1/chat*` request flows through:

1. **request-context** — assigns `correlationId`, start time.
2. **authenticate** — resolves the `psk_` key (or JWT) to a principal (`org → project → key → user`, role, scopes, provider allowlist).
3. **rate-limit** — token bucket per principal; resolves the effective **policy** into `res.locals`.
4. **ChatService** takes over and, in order:
   - **security scan** — detect → redact / block (injection always blocks). One choke point, so native, OpenAI-compat, Anthropic-compat, template-rendered, and workflow prompts are all covered.
   - **cache** — exact-match (then optional semantic) lookup for deterministic requests.
   - **budget** — reserve-then-settle spend (bounds concurrent overspend).
   - **route** — order candidate `(provider, model)` targets by strategy; try each with retry + fallback.
   - **forward** — call the provider adapter; normalize the response.
   - **cost** — integer **micro-units** from the model's pricing.
   - **cache store** + **emit** `request.completed`.

Blocked/rate-limited/budget-denied requests short-circuit with the right status and are recorded as
security/ratelimit events (not the request log). Full detail: [04-request-lifecycle](04-request-lifecycle.md).

## Subsystems

| Subsystem | What it does | Key code |
|---|---|---|
| **Providers** | One `ProviderAdapter` per vendor behind a registry; a shared OpenAI-compatible engine + Gemini/Anthropic mappers. | `packages/providers` |
| **Security** | Regex/checksum detectors + optional sidecars (injection classifier, NER PII, Gitleaks), cross-layer fusion, adaptive thresholds. | `services/security*.ts`, `infrastructure/security` |
| **Budgets** | Reserve→settle spend counters; threshold/exceeded events. | `services/budget.service.ts` |
| **Routing** | Strategy registry (explicit/cheapest/fastest/fallback/balanced), health+price aware. | `services/routing.service.ts` |
| **Caching** | Exact + semantic prompt cache; hit analytics. | `services/cache-key.ts`, `infrastructure/cache` |
| **Analytics** | `requests` (write model) → `costRollups` (read model) via the aggregator worker; overview/usage/cost/latency/forecast APIs. | `services/analytics.service.ts`, `workers/aggregator.ts` |
| **Governance** | Budgets, alerts (dedup+throttle→channels), audit log, security events + feedback. | `http/controllers/governance.controller.ts` |
| **Health/Billing** | Provider health probes + circuit breaker; provider/service balance monitoring. | `workers/monitor.ts`, `services/billing.service.ts` |
| **Auth** | `psk_` API keys (apps) + dashboard session JWTs (humans); composable strategies; RBAC. | `infrastructure/auth`, `services/auth.service.ts` |
| **AI-native** | Prompt templates + A/B, workflows, eval scorecards, prompt analyzer/optimizer. | `services/{template,workflow,eval,prompt-*}.service.ts` |

## Data model

- **System of record (Mongo or memory):** `organizations`, `projects`, `users`, `apiKeys`,
  `requests`, `policies`, `budgets`, `alerts`, `auditLogs`, `providerHealth`, `securityEvents`,
  `securityThresholds`, `cacheEntries`.
- **Read model:** `costRollups` (day + month × provider/project/user/model), maintained idempotently
  by the aggregator so at-least-once event delivery can't double-count.
- **Money:** integer **micro-units** end-to-end; converted only for display.
- Details + indexes: [05-database-design](05-database-design.md).

## Events & workers

Side effects are decoupled via an **event bus** (in-proc, or durable Redis Streams). Producers emit
`request.completed/failed`, `security.violation`, `budget.*`, `cache.*`, `provider.health.changed`,
`audit.action`, `alert.triggered`. Workers (usage-recorder, aggregator, alert-engine/dispatcher,
audit-recorder, security-recorder, monitor) consume them. With `EVENT_BUS=redis` you can run HTTP and
workers as separate processes (`ROLE=gateway` / `ROLE=worker`). See [09-event-flow](09-event-flow.md).

## Extension points (registries)

Add capability without touching core — register into a registry:

- **Provider** — implement `ProviderAdapter`, register it. [07-provider-adapters](07-provider-adapters.md)
- **Detector** — implement `Detector`, add to the detector registry.
- **Middleware**, **cache backend**, **alert channel**, **auth strategy**, **routing strategy** — same
  pattern. See [12-plugin-system](12-plugin-system.md).

## Deployment topologies

- **Local / demo:** one process, all in-memory, zero infra (`pnpm dev`).
- **Single-node prod:** one process + Mongo + Redis (`docker-compose.prod.yml`).
- **Scaled:** `ROLE=gateway` replicas (HPA) + `ROLE=worker` replicas + Mongo + Redis Streams (Helm
  chart at `deploy/helm/promptshield`).
- **Security sidecars (optional):** `injection-guard`, `pii-guard`, `secrets-guard` containers, wired by
  their `SECURITY_*_URL` env. See [`docker/`](../docker) and the DR runbook.

See the [Environment Reference](ENVIRONMENT.md) for every switch and
[Production readiness](17-production-readiness.md) for SLOs, scaling, and runbooks.
