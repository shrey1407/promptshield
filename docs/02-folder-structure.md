# 2. Folder Structure

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

PromptShield is a **pnpm monorepo**. This document details the internal layout — first the
monorepo top level, then the gateway backend (the most important part), then the dashboard.
For the community/repo-root files see [repository structure](14-repo-structure.md).

## 2.1 Monorepo top level

```
promptshield/
├── apps/
│   ├── gateway/         # Express backend: data plane + control plane
│   └── dashboard/       # React control-plane UI
├── packages/
│   ├── core/            # domain: entities, value objects, PORTS (interfaces). Zero deps.
│   ├── providers/       # provider adapters (implement ProviderAdapter port)
│   ├── shared/          # cross-cutting types, DTOs, constants, pure utils
│   └── sdk/             # typed client SDK for consumer apps (published to npm)
├── docs/                # architecture documentation (this folder)
├── docker/              # Dockerfiles + docker-compose for dev/prod
├── deploy/              # Helm charts, k8s manifests (enterprise)
├── scripts/             # dev tooling, seeders, migrations runner
├── .github/             # workflows, issue/PR templates
├── package.json         # workspace root
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── README.md
```

**Dependency rule between packages:** `core` depends on nothing. `providers` and `shared`
depend only on `core`. `apps/*` depend on `core`, `providers`, `shared`. Nothing depends on
`apps/*`. This enforces the clean-architecture direction at the package boundary.

## 2.2 Gateway backend — `apps/gateway/src`

The user's required separation — `controllers, services, middleware, providers,
repositories, modules, core, shared, config, utils` — is realized here inside clean
architecture layers. Each concern is a **module** (feature slice) that plugs into the shared
layers.

```
apps/gateway/src/
├── main.ts                     # composition root: build container, start server + workers
├── app.ts                      # Express app assembly (routes + global middleware)
│
├── config/                     # configuration (schema-validated env, per-env overrides)
│   ├── index.ts                # loads + validates config, exports typed Config
│   ├── schema.ts               # zod/convict schema
│   └── env.ts
│
├── core/                       # re-exports from packages/core used app-wide (ports, errors)
│   └── container.ts            # DI container wiring (ports → concrete adapters)
│
├── http/                       # INTERFACE layer (delivery)
│   ├── routes/                 # route definitions -> controllers
│   │   ├── v1.routes.ts        # data plane: /v1/chat, /v1/embeddings, ...
│   │   └── admin.routes.ts     # control plane: /api/*
│   ├── controllers/            # thin: parse DTO, call service, format response
│   │   ├── chat.controller.ts
│   │   ├── analytics.controller.ts
│   │   ├── project.controller.ts
│   │   └── ...
│   ├── middleware/             # the request pipeline (ordered) — see docs/08
│   │   ├── pipeline.ts         # composes the ordered chain
│   │   ├── request-context.ts  # correlation id, start timer, RequestContext
│   │   ├── authenticate.ts
│   │   ├── rate-limit.ts
│   │   ├── budget-guard.ts
│   │   ├── security-scan.ts
│   │   ├── cache-lookup.ts
│   │   ├── error-handler.ts
│   │   └── ...
│   └── dto/                    # request/response DTOs + validation
│
├── services/                   # APPLICATION layer (use-cases). Provider/DB-agnostic.
│   ├── chat.service.ts         # orchestrates a chat request end-to-end
│   ├── usage.service.ts        # records + queries usage
│   ├── cost.service.ts         # cost estimation + analytics rollups
│   ├── budget.service.ts       # budget checks + counters
│   ├── security.service.ts     # runs detectors, applies policy
│   ├── ratelimit.service.ts
│   ├── cache.service.ts
│   ├── provider-health.service.ts
│   ├── audit.service.ts
│   ├── alert.service.ts
│   └── billing.service.ts
│
├── infrastructure/             # INFRASTRUCTURE layer (adapters that implement ports)
│   ├── db/
│   │   ├── mongo.client.ts
│   │   └── migrations/
│   ├── repositories/           # Repository pattern impls (one per aggregate)
│   │   ├── organization.repo.ts
│   │   ├── project.repo.ts
│   │   ├── user.repo.ts
│   │   ├── api-key.repo.ts
│   │   ├── request.repo.ts     # usage log
│   │   ├── policy.repo.ts
│   │   ├── budget.repo.ts
│   │   ├── audit.repo.ts
│   │   ├── alert.repo.ts
│   │   └── provider-health.repo.ts
│   ├── cache/                  # CacheStore impls
│   │   ├── redis-cache.store.ts
│   │   └── memory-cache.store.ts   # dev/test
│   ├── events/                 # EventBus impls
│   │   ├── redis-event-bus.ts
│   │   └── in-memory-event-bus.ts
│   ├── ratelimit/              # RateLimiter impls (Redis token bucket)
│   ├── security/               # detector implementations (regex, entropy, model-based)
│   ├── alerting/               # AlertChannel impls (slack, email, webhook, pagerduty)
│   └── billing/                # provider billing clients (optional per provider)
│
├── modules/                    # FEATURE modules (self-contained vertical slices)
│   ├── analytics/              # cost/usage aggregation queries + forecast
│   ├── health-monitor/         # background prober wiring
│   └── ...                     # new features land here without touching core
│
├── workers/                    # background consumers of the event bus
│   ├── usage-recorder.worker.ts
│   ├── aggregator.worker.ts
│   ├── health-prober.worker.ts
│   └── alert-dispatcher.worker.ts
│
├── shared/                     # app-local helpers (mappers, guards) — pure, no I/O
└── utils/                      # logger, id generation, hashing, time helpers
```

### How the required folders map

| Required term | Location | Role |
|---------------|----------|------|
| `controllers` | `http/controllers` | HTTP delivery, thin |
| `services`    | `services/` | application use-cases |
| `middleware`  | `http/middleware` | the ordered pipeline |
| `providers`   | `packages/providers` | provider adapters |
| `repositories`| `infrastructure/repositories` | data access |
| `modules`     | `modules/` | feature slices |
| `core`        | `packages/core` (+ `src/core` wiring) | domain entities + ports |
| `shared`      | `packages/shared`, `src/shared` | reusable types/helpers |
| `config`      | `config/` | typed configuration |
| `utils`       | `utils/` | small pure utilities |

## 2.3 Provider package — `packages/providers`

```
packages/providers/src/
├── index.ts                    # registerBuiltInProviders(registry)
├── registry.ts                 # ProviderRegistry (name -> factory)
├── base/
│   ├── base-adapter.ts         # shared retry/timeout/error mapping
│   └── http-provider.ts        # helper for OpenAI-compatible HTTP providers
├── openai/openai.adapter.ts
├── anthropic/anthropic.adapter.ts
├── gemini/gemini.adapter.ts
├── deepseek/deepseek.adapter.ts
├── groq/groq.adapter.ts
├── fireworks/fireworks.adapter.ts
├── together/together.adapter.ts
├── openrouter/openrouter.adapter.ts
├── ollama/ollama.adapter.ts
└── vllm/vllm.adapter.ts
```

Each provider folder is self-contained: adapter, model/pricing table, request/response
mappers, and tests. Adding one is a new folder + one line in `index.ts` — see
[provider adapters](07-provider-adapters.md).

## 2.4 Core package — `packages/core`

```
packages/core/src/
├── entities/          # Organization, Project, User, ApiKey, RequestRecord, Policy, Budget...
├── value-objects/     # TokenUsage, Cost, ModelId, ProviderName, RateLimitWindow...
├── ports/             # INTERFACES only: ProviderAdapter, Repository, CacheStore,
│                      #   EventBus, AlertChannel, AuthStrategy, RateLimiter, TokenCounter
├── errors/            # typed domain errors (PolicyViolation, BudgetExceeded, ...)
└── events/            # event names + payload types
```

## 2.5 Dashboard — `apps/dashboard/src`

```
apps/dashboard/src/
├── main.tsx
├── app/
│   ├── router.tsx
│   └── providers.tsx           # QueryClientProvider, theme, auth
├── pages/                      # one per dashboard section (docs requirement #11)
│   ├── overview/  usage/  cost/  security/  projects/  users/
│   ├── organizations/  provider-health/  cache/  logs/
│   └── budgets/  alerts/  settings/
├── features/                   # feature-scoped hooks + components
│   ├── cost-analytics/         # Recharts charts + queries
│   ├── provider-health/
│   └── ...
├── components/                 # shared UI (design system, Tailwind)
├── api/                        # typed client + TanStack Query hooks (uses packages/sdk)
├── hooks/
├── lib/                        # formatters, constants
└── styles/
```

The dashboard talks **only** to the control-plane API (`/api/*`); it never calls providers
directly.
