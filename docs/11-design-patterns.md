# 11. Design Patterns Used

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

Each pattern is here to solve a concrete PromptShield problem, not for its own sake. This is
the map from "pattern" → "where" → "why".

## 11.1 Summary

| Pattern | Where | Problem it solves |
|---------|-------|-------------------|
| **Clean / Hexagonal architecture** | whole backend | keep business + provider logic independent of HTTP/DB; test at the port boundary |
| **Ports & Adapters** | `core/ports` + `infrastructure`, `packages/providers` | swap Mongo/Redis/providers without touching use-cases |
| **Adapter** | provider adapters | hide each vendor's wire format behind one interface |
| **Registry + Factory** | `ProviderRegistry`, detector/channel registries | discover + instantiate plugins by name at runtime |
| **Strategy** | routing (`explicit`/`cheapest`/`fastest`/`fallback`), auth strategies, cache backends | choose an algorithm at runtime by config |
| **Chain of Responsibility** | middleware pipeline | ordered, composable guards that can short-circuit |
| **Repository** | `infrastructure/repositories` | isolate persistence; services depend on interfaces |
| **Unit of Work / Aggregate** | domain entities | consistency boundaries per tenant aggregate |
| **Dependency Injection** | composition root / container | wire ports→adapters once; inject everywhere; test with fakes |
| **Observer / Pub-Sub** | event bus | decouple side-effects (usage, audit, alerts) from the hot path |
| **Decorator** | retry/timeout/cache/circuit-breaker wrappers around adapters | add cross-cutting behavior without editing adapters |
| **Circuit Breaker** | `BaseAdapter` per provider+model | stop hammering a failing provider; enable fallback |
| **Facade** | `POST /v1/chat` / `ChatService` | one simple entry over a complex subsystem |
| **Value Object** | `TokenUsage`, `Cost`, `ModelId`, `RateLimitWindow` | make invariants explicit and immutable |
| **Specification / Policy** | effective-policy resolution, alert rules | compose configurable rules (rate/budget/security) |
| **CQRS-lite** | writes → `requests`; reads → `costRollups` | separate high-volume writes from fast analytical reads |
| **Materialized View** | `costRollups`, `cacheEntries` | pre-aggregate so dashboards never scan raw rows |
| **Builder** | pipeline assembly, RequestContext | assemble complex objects from config deterministically |
| **Template Method** | `BaseAdapter.chat` (map→call→normalize→price) | fix the algorithm skeleton, let subclasses fill steps |

## 11.2 The load-bearing ones

### Ports & Adapters (Hexagonal)
The domain defines *ports* (`ProviderAdapter`, `Repository`, `CacheStore`, `EventBus`,
`AlertChannel`, `AuthStrategy`, `RateLimiter`). Infrastructure provides *adapters*. Use-cases
depend only on ports. Result: the entire gateway runs against in-memory fakes in tests, and a
contributor swapping Redis for Memcached or Mongo for Postgres implements one port — nothing
in `services/` changes.

```mermaid
graph LR
    UC[ChatService] --> P1{{ProviderAdapter}}
    UC --> P2{{CacheStore}}
    UC --> P3{{EventBus}}
    P1 -. impl .- OpenAIAdapter
    P2 -. impl .- RedisCacheStore
    P3 -. impl .- RedisStreamsEventBus
```

### Adapter + Registry + Factory (providers)
`ProviderRegistry.register(name, factory)` lets built-in and third-party providers be
discovered by name and instantiated per `providerConfig`. The router asks the registry for an
adapter; it never imports a concrete provider. See [provider adapters](07-provider-adapters.md).

### Chain of Responsibility (pipeline)
Middleware form an ordered chain; each may enrich context, reject, or call `next()`. Order
and membership come from config, so operators reorder/disable stages and contributors insert
new ones without editing the core handler. See [middleware pipeline](08-middleware-pipeline.md).

### Strategy (routing, auth, cache, rate-limit)
Behavior that has multiple valid algorithms is a strategy chosen at runtime:
- **RoutingStrategy** — `explicit` (MVP) → `cheapest`/`fastest`/`fallback`/`load-balance`.
- **AuthStrategy** — static API key (MVP) → JWT/OIDC/mTLS.
- **CacheStore** — exact Redis (MVP) → semantic (embeddings).
- **RateLimiter** — fixed-window → token-bucket → sliding-log.

New strategies drop in behind the same interface — the [roadmap](13-roadmap.md) is largely "add
strategies," not "rewrite core."

### Observer / Pub-Sub (events)
Producers publish; consumers subscribe. Adding a reaction (a new evaluator, a warmer, a
metrics sink) is a new subscriber with zero producer changes. See [event flow](09-event-flow.md).

### Decorator + Circuit Breaker (resilience)
Retry, timeout, and circuit-breaking wrap the raw adapter call as decorators, so resilience
is uniform across all providers and independent of any provider's code.

### CQRS-lite + Materialized Views (analytics)
The write model is the append-only `requests` log; the read model is `costRollups`/
`cacheEntries` maintained by the aggregator worker off the event stream. Dashboards read small
pre-aggregated documents, so analytics stay fast no matter the traffic volume.

## 11.3 Dependency Injection & the composition root

A single **composition root** (`main.ts` → `core/container.ts`) constructs every adapter and
injects it wherever its port is needed. No module `new`s its dependencies. Benefits:
- swap real infra for fakes in tests by changing one wiring file;
- enforce the dependency direction (inner layers can't import outer ones);
- make the plugin system trivial — registering a plugin is just adding a binding.

## 11.4 Anti-patterns deliberately avoided

- **No God object / monolith controller** — controllers are thin; logic lives in services.
- **No provider `if/else` in core** — replaced by the adapter registry.
- **No synchronous logging/alerting on the hot path** — replaced by the event bus.
- **No scanning raw rows for dashboards** — replaced by materialized rollups.
- **No secrets in code or logs** — hashes + secret-manager refs, redaction in loggers.
