# 3. Core Modules

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

A module is a cohesive unit with one responsibility, a public **service** (application
layer), the **ports** it depends on, and the **events** it emits/consumes. Modules never
reach into each other's internals — they talk through services and the event bus.

## 3.1 Module map

```mermaid
graph TD
    Chat[Gateway / Chat] --> Auth
    Chat --> RateLimit
    Chat --> Budget
    Chat --> Security
    Chat --> Cache
    Chat --> Routing
    Routing --> Providers
    Chat --> Usage
    Usage --> Cost
    Chat -. events .-> Bus[(Event Bus)]
    Bus --> Usage
    Bus --> Audit
    Bus --> Alerts
    Bus --> Analytics
    Health --> Providers
    Health -. events .-> Bus
    Billing --> Providers
    Analytics --> Cost
```

## 3.2 Module catalog

### Gateway / Chat  (`services/chat.service.ts`)
- **Responsibility:** orchestrate one AI request end-to-end: validate → (pipeline already ran
  policy) → select adapter → call provider → normalize → compute usage/cost → emit events →
  return.
- **Depends on ports:** `ProviderAdapter` (via registry), `CacheStore`, `EventBus`,
  `TokenCounter`, `CostEstimator`.
- **Emits:** `request.received`, `request.completed`, `request.failed`, `cache.hit/miss`.

### Auth & Tenancy  (`AuthStrategy` port + `authenticate` middleware)
- **Responsibility:** turn an inbound API key into a resolved
  `RequestContext{ organization, project, apiKey, user, roles, scopes }`.
- **Ports:** `ApiKeyRepository`, `AuthStrategy` (pluggable: static key, JWT, OIDC later).
- **Emits:** nothing on hot path; `audit.action` on key lifecycle via control plane.
- **Enforces:** key active, not expired, scope allows the requested route/provider.

### Rate Limiting  (`ratelimit.service.ts`, `RateLimiter` port)
- **Responsibility:** enforce request-rate and token/spend windows per user/project/org.
- **Ports:** `RateLimiter` (Redis token bucket), `PolicyRepository`.
- **Emits:** `ratelimit.exceeded`. Rejects with `429`.

### Budget  (`budget.service.ts`)
- **Responsibility:** pre-flight check that projected spend is within daily/monthly caps;
  post-flight increment of actual spend.
- **Ports:** `BudgetRepository`, Redis counters, `EventBus`.
- **Emits:** `budget.threshold` (e.g. 80%), `budget.exceeded`. Can warn or hard-stop by policy.

### Security  (`security.service.ts`, detector plugins)
- **Responsibility:** scan prompt (and optionally response) for PII, secrets, credit cards,
  emails, phones, API keys, JWTs, passwords, and prompt-injection patterns; apply the org's
  security policy (`log` | `redact` | `block`).
- **Ports:** `Detector[]` (registry), `SecurityPolicyRepository`, `EventBus`.
- **Emits:** `security.violation` (with severity + categories). May reject with `422`.

### Cache  (`cache.service.ts`, `CacheStore` port)
- **Responsibility:** deterministic key from normalized request; exact-match lookup/store;
  TTL; hit accounting. Semantic cache is a future `CacheStore` impl.
- **Ports:** `CacheStore` (Redis), `EventBus`.
- **Emits:** `cache.hit`, `cache.miss`.

### Routing / Provider Selection  (`modules/routing`)
- **Responsibility:** map the request's `provider`+`model` to a concrete adapter. MVP: direct
  (explicit provider). Future: strategy-based (cheapest/fastest/fallback/load-balance) — see
  [roadmap](13-roadmap.md).
- **Ports:** `ProviderRegistry`, `RoutingStrategy` (pluggable).

### Providers  (`packages/providers`)
- **Responsibility:** implement `ProviderAdapter` for each vendor; hide wire-format
  differences; expose `chat`, `stream`, `countTokens`, `estimateCost`, `healthCheck`,
  `listModels`, optional `getBilling`. See [doc 7](07-provider-adapters.md).

### Usage Tracking  (`usage.service.ts`)
- **Responsibility:** persist a `RequestRecord` per call (provider, model, latency, in/out
  tokens, cost, cacheHit, status, org/project/user, timestamp). Runs off the event bus so it
  never blocks the response.
- **Ports:** `RequestRepository`, consumes `request.completed/failed`.

### Cost Analytics  (`cost.service.ts`, `modules/analytics`)
- **Responsibility:** price each request; produce rollups (daily/monthly × provider/project/
  user/model); forecast month-end spend; surface top-expensive prompts/teams, avg latency,
  token consumption.
- **Ports:** `RequestRepository`, pricing tables (from provider adapters), `CacheStore` for
  memoized rollups.

### Provider Health  (`provider-health.service.ts`, `modules/health-monitor`)
- **Responsibility:** background probing + passive signal collection → latency, availability,
  error rate, success rate, rate-limit headroom, health status per provider/model.
- **Ports:** `ProviderAdapter.healthCheck`, `ProviderHealthRepository`, `EventBus`.
- **Emits:** `provider.health.changed`.

### Billing Integration  (`billing.service.ts`)
- **Responsibility:** where a provider exposes billing APIs, pull balance/credits/quota/usage.
  Optional and per-provider (via `ProviderAdapter.getBilling?`).
- **Emits:** `alert.triggered` on low credits (through Alerts).

### Audit  (`audit.service.ts`)
- **Responsibility:** record every administrative action (key created, budget changed,
  security rule updated, provider added, user deleted) with actor, target, before/after.
- **Ports:** `AuditRepository`, consumes `audit.action`.

### Alerting  (`alert.service.ts`, `AlertChannel` port)
- **Responsibility:** evaluate alert rules against events; dispatch to channels
  (slack/email/webhook/pagerduty). Dedup + throttle.
- **Ports:** `AlertChannel[]` (registry), `AlertRepository`, consumes many events.

## 3.3 Module contract (what every module exposes)

Each module ships a small, uniform surface so it can be wired by the DI container and
extended by contributors:

| Element | Purpose |
|---------|---------|
| **Service** | the public use-case API other modules call |
| **Ports used** | interfaces it needs — injected, never `new`-ed |
| **Events in/out** | how it participates in the event flow |
| **Policy/config** | schema for its configurable behavior |
| **Registry (if plugin host)** | e.g. Security owns `Detector` registry; Alerts owns `AlertChannel` registry |

See [design patterns](11-design-patterns.md) for how these are composed and
[plugin system](12-plugin-system.md) for how the registries are populated.
