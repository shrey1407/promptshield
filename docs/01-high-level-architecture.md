# 1. High-Level Architecture

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

## 1.1 Goal

PromptShield is a **gateway and control plane** for all of an organization's LLM traffic.
Two concerns run side by side:

- **Data plane** — the hot path. Receives an AI request, authorizes it, applies policy
  (rate limit, budget, security), checks cache, routes to a provider, normalizes the
  response, meters usage, returns. Must be low-latency and horizontally scalable.
- **Control plane** — configuration and observation. Manages orgs/projects/keys, policies,
  budgets, provider configs, and serves analytics, health, audit, and alerts to the
  dashboard. Read-heavy, not latency-critical.

Both planes share the same database and event bus but are deployed and scaled independently.

## 1.2 System context (C4 level 1)

```mermaid
graph TD
    subgraph Consumers["Company applications"]
        A1[Web app]
        A2[Backend service]
        A3[Slack bot]
        A4[VSCode extension]
        A5[Internal tools]
    end

    subgraph PS["PromptShield"]
        GW[Gateway data plane<br/>POST /v1/chat]
        CP[Control plane API<br/>/api/*]
        DASH[React dashboard]
    end

    subgraph Providers["LLM providers"]
        P1[OpenAI]
        P2[Anthropic]
        P3[Gemini]
        P4[DeepSeek / Groq / Fireworks /<br/>Together / OpenRouter]
        P5[Ollama / vLLM self-hosted]
    end

    A1 & A2 & A3 & A4 & A5 -->|API key + request| GW
    GW --> P1 & P2 & P3 & P4 & P5
    Admin[Platform / team admins] --> DASH
    DASH --> CP
    GW -.usage / events.-> CP
```

## 1.3 Container view (C4 level 2)

```mermaid
graph LR
    subgraph Edge
        LB[Load balancer / ingress]
    end

    subgraph DataPlane["Gateway (apps/gateway) — data plane"]
        MW[Middleware pipeline]
        ADP[Provider adapter registry]
    end

    subgraph ControlPlane["Gateway (apps/gateway) — control plane"]
        ADMIN[Admin & analytics controllers]
    end

    subgraph Workers["Background workers"]
        AGG[Usage aggregator]
        HEALTH[Health prober]
        ALERT[Alert dispatcher]
    end

    subgraph Data
        MDB[(MongoDB)]
        RDS[(Redis)]
    end

    DASH[Dashboard SPA] --> LB
    Clients[Client apps] --> LB
    LB --> MW
    LB --> ADMIN
    MW --> ADP
    MW <--> RDS
    MW --> MDB
    ADMIN --> MDB
    ADMIN --> RDS
    MW -->|events| RDS
    RDS -->|pub/sub| Workers
    Workers --> MDB
    HEALTH --> ADP
```

Notes:
- The gateway process serves **both** planes in the MVP (one deployable). At scale the same
  image runs with a role flag so data-plane and control-plane replicas scale separately.
- **Workers** subscribe to the event bus and do everything that must not block the hot path:
  writing detailed usage rows, aggregating rollups, probing provider health, dispatching
  alerts. In the MVP these run in-process; later they are separate deployments.

## 1.4 Layered (clean) architecture

Dependencies point **inward only**. Inner layers know nothing about outer layers.

```mermaid
graph TD
    subgraph L4["interface — HTTP / delivery"]
        RT[Routes] --> CT[Controllers] --> MWL[Middleware]
    end
    subgraph L3["application — use-cases / services"]
        UC[Services: ChatService, UsageService,<br/>BudgetService, SecurityService, ...]
    end
    subgraph L2["domain — core"]
        ENT[Entities + Value Objects]
        PORT[Ports: ProviderAdapter, Repository,<br/>CacheStore, EventBus, AlertChannel]
    end
    subgraph L1["infrastructure — adapters"]
        REPO[Mongo repositories]
        CACHE[Redis cache]
        PROV[Provider adapters]
        BUS[Event bus impl]
        EXT[Alert channels, billing clients]
    end

    L4 --> L3 --> L2
    L1 -->|implements ports of| L2
    L3 -->|depends on ports, not impls| L2
```

| Layer | Package/dir | Depends on | Contains | Never contains |
|-------|-------------|-----------|----------|----------------|
| **domain** | `packages/core` | nothing | entities, value objects, port interfaces, domain errors | Express, Mongo, axios |
| **application** | `apps/gateway/src/services` | domain | use-cases orchestrating ports | HTTP objects, DB drivers |
| **infrastructure** | `apps/gateway/src/infrastructure`, `packages/providers` | domain (ports) | repositories, cache, adapters, bus | business rules |
| **interface** | `apps/gateway/src/http` | application | routes, controllers, middleware, DTOs | provider/DB details |

Why: business logic and provider logic can be tested and swapped without HTTP or a
database, and contributors extend at the port boundary — see
[design patterns](11-design-patterns.md) and the [plugin system](12-plugin-system.md).

## 1.5 Cross-cutting concerns

| Concern | Where it lives | Mechanism |
|---------|----------------|-----------|
| Auth & tenancy | interface middleware + `AuthStrategy` port | API key → resolve `Organization/Project/ApiKey/User` |
| Rate limiting | middleware + Redis | atomic counters (token bucket / fixed window) |
| Budgets | middleware + `BudgetService` | Redis spend counters, Mongo source of truth |
| Security scanning | middleware + `SecurityService` | detector plugins (regex + heuristics + optional model) |
| Caching | middleware + `CacheStore` | Redis exact-match; semantic later |
| Observability | everywhere | structured logs, metrics, `RequestContext` correlation id |
| Events | app + infra | `EventBus` port, Redis pub/sub impl |
| Config | `config/` + env | schema-validated, per-environment |

## 1.6 Deployment topologies

- **Single node (dev / small):** one gateway container + MongoDB + Redis via
  docker-compose. Workers in-process.
- **Horizontal (production):** N stateless gateway replicas behind a load balancer;
  MongoDB replica set; Redis (cluster or managed). Workers as separate deployments driven
  by the event bus.
- **Enterprise:** Kubernetes + Helm, data-plane and control-plane as distinct
  deployments/HPA targets, multi-region Redis for cache locality, provider-adapter routing
  and fallback (see [roadmap](13-roadmap.md)).

## 1.7 Design principles

1. **Provider-agnostic core.** Nothing in domain/application knows a provider's wire format.
2. **Policy before provider.** Auth, rate, budget, and security run before any upstream call.
3. **Never block the hot path.** Side-effects (detailed logging, aggregation, alerts) are
   event-driven and async.
4. **Everything is a plugin.** Providers, middleware, caches, storage, alerts, auth — all
   behind ports with a registry.
5. **Fail safe and explicit.** On policy violation, return a typed error early; on provider
   failure, surface a normalized error (and later, fall back).
6. **Multi-tenant by construction.** Every stored record and every counter is scoped by
   `organizationId` / `projectId`.
