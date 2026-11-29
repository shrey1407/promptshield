# 13. Roadmap: MVP → Enterprise

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

Phased so each phase ships something usable and every later phase is *additive* — new
adapters, strategies, and subscribers behind existing ports, rarely a rewrite. "The
Kubernetes of AI gateways" is reached by growing the ecosystem around stable ports, not by
enlarging the core.

## 13.1 Phase map

```mermaid
timeline
    title PromptShield delivery phases
    Phase 0 MVP : Single-endpoint gateway : Auth + usage log
    Phase 1 : Multi-provider adapters : Exact cache + rate limit
    Phase 2 : Dashboard + cost analytics : Rollups + forecast
    Phase 3 : Security + budgets + alerts : Audit logs
    Phase 4 : Provider health + billing : Multi-tenant RBAC
    Phase 5 Enterprise : Routing/fallback : Semantic cache : HA + Helm
    Phase 6 AI features : Evals : A/B : Prompt versioning : Optimization
```

## 13.2 Phase 0 — MVP (walking skeleton)

**Goal:** one app can call one provider through PromptShield and see it logged.
- `POST /v1/chat` with `explicit` routing.
- Two adapters: **OpenAI** + **Anthropic** (proves the abstraction across two wire formats).
- API-key auth; `Organization → Project → ApiKey → User` created via seed/CLI.
- `RequestRecord` written per call (async via in-memory event bus).
- Redis exact cache (basic), fixed-window rate limit.
- docker-compose (gateway + Mongo + Redis). Health endpoint. Contract-test harness for adapters.

**Exit:** send a chat, get a normalized response, see the row + cost estimate.

## 13.3 Phase 1 — Multi-provider + core policy
- Adapters: **Gemini, DeepSeek, Groq, Fireworks, Together, OpenRouter, Ollama, vLLM**
  (most via `BaseHttpProvider`).
- Streaming (SSE) end-to-end.
- Token-bucket rate limiting; per-user/project/org scopes.
- Cache TTL policies + `cacheEntries` metadata + hit analytics.
- `/v1/models`, `/v1/providers`, `/v1/embeddings`.
- Client SDK (`packages/sdk`) v0.

**Exit:** any of 10 providers reachable through one contract with caching + rate limits.

## 13.4 Phase 2 — Dashboard + cost analytics
- React dashboard shell: Overview, Usage, Cost, Logs, Settings.
- Aggregator worker → `costRollups`; charts via Recharts.
- Cost by day/month/provider/project/user/model; **month-end forecast**; top-expensive
  prompts/teams; avg/p95 latency; token consumption.
- Log explorer over `requests`.

**Exit:** a manager can see spend and usage sliced every requested way.

## 13.5 Phase 3 — Security, budgets, alerts, audit
- Security middleware + detectors: PII, emails, phones, credit cards, API keys, JWTs,
  passwords, secrets (entropy), prompt-injection heuristics. Policy actions `log/redact/block`.
- Budgets (daily/monthly, soft/hard) with Redis counters + reconciliation.
- Alert engine + channels (Slack, email, webhook): budget exceeded, high latency, provider
  offline, low credits, large prompt, injection, repeated failures.
- Audit logs for every admin action + audit UI.
- Dashboard: Security, Budgets, Alerts, Audit sections.

**Exit:** governance is enforceable and observable; nothing sensitive leaks silently.

## 13.6 Phase 4 — Health, billing, RBAC, hardening
- Health prober + circuit breakers; provider comparison dashboard; `provider.health.changed`
  alerts.
- Optional billing clients where vendors expose APIs (balance/credits/quota) + low-credit
  alerts.
- Full RBAC (owner/admin/member/viewer) + org/project scoping across API and UI.
- Redis Streams event bus (durable), separate worker deployments.
- Secret-manager integration for provider credentials.

**Exit:** production-ready for a single organization at scale.

## 13.7 Phase 5 — Enterprise
- **Routing strategies:** cheapest / fastest / fallback / weighted / canary / load-balance;
  retry policies; multi-key rotation per provider.
- **Semantic cache** (`CacheStore` impl over embeddings + vector store).
- **HA:** Helm charts, HPA, data-plane/control-plane split, multi-region Redis.
- Response compression; per-tenant pipelines; SSO/OIDC + SCIM; usage-based chargeback/export.
- SOC2-oriented audit exports; PrivateLink/VPC deployment guides.

**Exit:** multi-team, multi-region, compliance-friendly platform.

## 13.8 Phase 6 — AI-native features (all additive)
Each attaches at an existing port or as an event subscriber:
- **Prompt optimization** (rewrite/compress) — a middleware + strategy.
- **AI-powered security analysis** — a model-based `Detector`.
- **LLM evaluation / benchmarking** — event subscriber + eval jobs; provider scorecards.
- **Prompt versioning + A/B testing** — versioned prompt registry + routing split + metrics.
- **Model benchmarking** — scheduled jobs over adapters feeding health/quality dashboards.
- **Workflow orchestration** — chain multiple gateway calls with policy per step.

## 13.9 Guiding invariants across phases

| Invariant | Consequence |
|-----------|-------------|
| Ports stay stable | later phases add adapters/strategies, not rewrites |
| Hot path stays thin | new work goes to workers/subscribers |
| Multi-tenant from day 1 | no "add tenancy later" migration |
| Everything measurable | every feature emits events + rollups |
| OSS-first | each capability is a documented extension point |

## 13.10 Suggested milestones / labels

`v0.1` Phase 0 · `v0.2` Phase 1 · `v0.3` Phase 2 · `v0.4` Phase 3 · `v0.5` Phase 4 ·
`v1.0` Phase 5 (Enterprise GA) · `v1.x+` Phase 6 modules. Track each as a GitHub milestone;
label issues `good-first-issue` heavily on Phase 1 adapters to bootstrap contributors.
