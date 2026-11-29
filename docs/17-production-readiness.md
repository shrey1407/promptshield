# 17. Production Readiness

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

The non-functional side of "production-grade": how PromptShield stays fast, observable,
resilient, secure, and operable at scale. The [development plan](15-development-plan.md)
references these as `[PR-§...]`, matching the `§` tags in the headings below. Pairs with the
[edge-case catalog](16-edge-cases.md).

---

## §slo — SLOs / SLIs & performance

PromptShield sits on the critical path of every AI call, so its **added** latency and
availability are the product.

| SLI | Target (SLO) |
|-----|--------------|
| Gateway availability (data plane) | 99.9% (99.95% enterprise/HA) |
| **Added** latency (overhead over direct provider call), p50 | < 8 ms |
| Added latency p95 / p99 | < 15 ms / < 30 ms |
| Cache lookup p99 | < 5 ms |
| Error rate (gateway-caused 5xx, excl. upstream) | < 0.1% |
| Event→rollup freshness (dashboard lag) | < 60 s p95 |
| Provider failover time (Phase 5) | < 1 s |

- **Error budget** drives release pace: burn the budget → freeze features, fix reliability.
- **Load testing** before each release: sustained + spike; verify the added-latency budget
  holds at target RPS; test with streaming + cache-miss (worst case).
- **Performance guards:** every hot-path stage has a latency metric; a regression that
  breaches the budget fails the release gate ([§checklist](#checklist--go-live-readiness-checklist)).

## §obs — Observability

Three pillars, correlation-id first.

**Logging** — *shipped:* structured JSON (pino); request-scoped log lines carry the
`correlationId`, and credential/authorization fields are redacted by the logger. Levels via
`LOG_LEVEL`. *Planned:* richer per-line context (org, project, provider, model) and sampling for
high-volume debug.

**Metrics** — *planned, not shipped.* Target: RED (Rate, Errors, Duration) per route + USE for
infra, plus domain metrics:
- per provider/model: request count, latency histogram, error rate, tokens, cost;
- cache hit ratio, tokens/cost saved;
- rate-limit rejections, budget thresholds/exceeds, security violations;
- event-bus lag, DLQ depth, worker throughput;
- circuit-breaker state per provider.
The plan is a Prometheus endpoint with Grafana dashboards; neither exists yet. Today the analytics
API (`/api/analytics/*`), the request log, and provider-health snapshots cover the domain signals.

**Tracing** — *planned, not shipped.* OpenTelemetry spans across the pipeline
(auth→…→provider) and the async consumers, linked by `correlationId`, so a slow request is
traceable stage-by-stage and into the provider call.

**Correlation** — *shipped:* the id returned to the client (`X-PromptShield-Correlation-Id`)
ties the HTTP response → `RequestRecord` → logs → events → audit. One id, whole story.

## §scaling — Scalability

| Layer | Strategy |
|-------|----------|
| **Data plane** | fully **stateless** → horizontal scale behind LB; HPA on CPU + RPS; no sticky sessions |
| **Control plane** | scaled separately (read-heavy); can run fewer, larger replicas |
| **Workers** | scale per consumer group by lag; independent deployments (Phase 4+) |
| **Redis** | cluster mode / managed; separate instances for cache vs counters vs streams if needed; region-local cache |
| **MongoDB** | replica set (HA) → sharded by `organizationId` for very high volume; time-series/monthly `requests` |
| **Connection pooling** | bounded pools per provider + per DB; backpressure over unbounded queueing |
| **Analytics** | always read `costRollups`/`cacheEntries`, never scan raw `requests` |
| **Hot-path minimalism** | only Redis + provider on the critical path; Mongo writes are async via events |

Data-plane and control-plane split at Phase 5 lets inference traffic and dashboard traffic
scale on independent curves.

## §resilience — Resilience & failure modes

**Patterns:** circuit breaker per provider+model, retries with exponential backoff + jitter
(idempotent calls only), per-call timeouts (connect vs read), bulkheads (provider pools
isolated), graceful degradation, provider fallback (Phase 5), idempotency keys.

**Failure-mode matrix — component down → behavior:**

| Component down | Data-plane behavior | Notes |
|----------------|--------------------|-------|
| One provider | breaker opens → `provider_unavailable` (or **fallback** Phase 5) + alert | other providers unaffected |
| All providers for a model | `503 provider_unavailable` after fallbacks + alert | fail fast, don't hang |
| Redis (cache) | cache bypassed (miss-through), requests still served | log + alert; latency ↑ slightly |
| Redis (counters) | rate-limit/budget **degradation policy**: fail-open (allow+alert) or fail-closed per config | default fail-open; hard-security tenants fail-closed |
| Redis (event stream) | hot path unaffected (publish best-effort/buffered); usage/alert lag | events buffered/retried; backfill on recovery |
| MongoDB (primary) | replica-set failover; writes retried (idempotent, majority) | brief write pause; reads from secondaries where safe |
| Worker(s) | usage/rollups/alerts lag, **not lost** (durable stream re-delivers) | scale up / restart; DLQ for poison |
| Control plane | dashboard/admin unavailable; **data plane keeps serving** | planes decoupled |
| Secret manager | cached creds continue; new/rotated creds may fail | cache creds with TTL; alert |

**Principle:** the data plane degrades but keeps serving inference; observation/governance may
lag but never loses durable data.

## §security — Security hardening

| Area | Controls |
|------|----------|
| **Secrets** | API keys salted-hashed; provider creds via secret manager (Vault/KMS); rotation without restart; nothing raw in Mongo/logs |
| **Transport** | TLS everywhere; mTLS option for service-to-service; HSTS |
| **AuthN/Z** | static keys → JWT/OIDC/SSO + SCIM; RBAC default-deny; scopes per key; `/api/*` rate-limited too |
| **Input** | strict DTO validation, body-size caps, content-type + encoding checks; ReDoS-safe patterns |
| **Tenant isolation** | every query tenant-scoped; per-tenant limits; no shared mutable hot-path state |
| **DoS** | rate limits, size caps, timeouts, connection caps, circuit breakers, optional WAF/IP allow-lists |
| **Supply chain** | pinned deps, `dependabot`, CodeQL, `pnpm audit`, **SBOM** on release, signed images |
| **Data protection** | PII redaction, cache/log redaction, no PII in URLs/query strings, encryption at rest (DB/secret store) |
| **Audit integrity** | append-only `auditLogs`, optional hash-chain, restricted access |
| **Vuln disclosure** | `SECURITY.md` private channel; security-path changes need maintainer review |

Threat-model each phase; the security pipeline itself is treated as sensitive code.

## §data — Data management, backup, retention

- **Backups:** MongoDB scheduled snapshots + PITR (oplog); Redis is reconstructable (cache
  expendable, counters reconciled from Mongo) but snapshot streams/counters where cheap.
- **Retention:** per data class — raw `requests` TTL (default 90d, configurable), rollups
  permanent, audit long-lived (compliance), cache short TTL, security raw-prompt store
  minimal/opt-in.
- **Reconciliation** *(planned, not shipped)*: a periodic job comparing Redis counters ↔ Mongo
  truth and rollup sums ↔ raw sums, alerting on divergence. Until then, re-seed spend counters by
  hand after a Redis loss (see the [DR runbook](guides/runbooks/dr.md)).
- **Migrations:** expand→migrate→contract, online + batched, backward-compatible, forward+
  rollback tested in CI; never a blocking lock on a large collection.
- **Right-to-erasure:** documented purge across raw/cache/vectors + rollup re-derivation
  ([EC-§compliance](16-edge-cases.md#compliance--compliance--data-lifecycle-phase-5)).

## §dr — Disaster recovery

| Target | Value (default; tighten for enterprise) |
|--------|------------------------------------------|
| **RPO** (max data loss) | ≤ 5 min (Mongo PITR); counters ≤ 1 reconcile interval |
| **RTO** (max downtime) | ≤ 30 min single-region; ≤ 5 min with multi-region standby |

- Restore runbook (DB snapshot + config + secrets) rehearsed in a **game-day** each release
  train.
- Multi-region (Phase 5): active-passive or active-active with region-local Redis and async
  Mongo replication; documented failover procedure.
- Infra as code (Helm/Terraform) so an environment is reproducible from source.

## §deploy — Deployment & release

- **Environments:** dev (compose) → staging → prod. Config layered per env, secrets injected.
- **Zero-downtime:** rolling / blue-green; **canary** with automated rollback on SLO breach.
- **Feature flags:** unfinished/risky features flag-gated, default-off, per-tenant capable.
- **Migration ordering:** backward-compatible migrations deploy **before** code needing them;
  contract step after old code is gone.
- **Graceful shutdown:** drain in-flight requests, stop accepting new, flush events, ack
  outstanding stream messages, close pools.
- **Artifacts:** signed container images, SBOM, pinned versions; Helm chart in `deploy/`.
- **Rollback:** every release rollback-tested; DB changes reversible or expand-only.

## §config — Configuration management

- Single typed, **schema-validated** config; **fail-fast at boot** on invalid/missing.
- Layered: defaults ← env ← secret manager; one resolved snapshot logged (redacted) at start.
- Provider configs validated for completeness on enable; incomplete → unhealthy with reason.
- No hot-path DB reads for config: effective policy resolved + cached with invalidation.

## §compliance — Compliance & governance

- **SOC2-oriented:** immutable audit, access controls, change management (ADRs + reviews),
  encryption, backups, monitoring — evidence exportable.
- **GDPR/privacy:** data-class retention, right-to-erasure, data-residency (region pinning),
  DPA-friendly self-hosting (data never leaves the customer's infra).
- **Access:** RBAC + SSO/SCIM; least privilege; audited admin actions.
- **Exports:** signed, dated chargeback/audit exports from rollups + audit logs.

## §runbooks — Operational runbooks

Each runbook: symptom → diagnosis → action → verification. Only
[disaster recovery](guides/runbooks/dr.md) is written up in `docs/guides/runbooks/` so far; the
rest are summarized here.

| Runbook | Trigger | Key actions |
|---------|---------|-------------|
| Provider outage | `provider.health.changed=down`, error spike | confirm breaker open; enable/verify fallback; comms; watch recovery + hysteresis |
| Redis outage | cache/counter errors | confirm degradation policy in effect; assess fail-open/closed exposure; restore; reconcile counters |
| Budget runaway | `budget.exceeded` storm / cost spike | identify tenant/project; enforce hard cap; rotate/limit key; review for abuse |
| Security incident | `security.violation` spike / leaked key | rotate affected keys; tighten policy to `block`; audit trail review; disclosure per `SECURITY.md` |
| DLQ growth | DLQ depth alert | inspect poison events; fix handler/data; replay; document root cause |
| Consumer lag | event freshness SLO breach | scale consumers; check slow downstream; verify no hot-path impact |
| Migration failure | deploy gate | halt rollout; roll back code (expand-only ⇒ safe); fix; re-run |
| Cost/usage divergence | reconciliation alert | compare rollups vs raw; rebuild rollups via replay; find double-count/idempotency gap |

## §checklist — Go-live readiness checklist

A version ships only when all are true:

**Reliability**
- [ ] Load test meets added-latency SLO at target RPS (stream + cache-miss).
- [ ] Failure-mode matrix behaviors verified (chaos test: kill provider/Redis/worker).
- [ ] Circuit breakers, timeouts, retries configured per provider.
- [ ] Graceful shutdown drains without lost events.

**Correctness**
- [ ] All adapters pass the conformance suite.
- [ ] Budget concurrency test: hard cap respected within tolerance.
- [ ] Rollup replay is idempotent (no double count).
- [ ] Every open [edge case](16-edge-cases.md) for shipped features is handled + tested.

**Observability**
- [ ] Metrics + dashboards + alerts exist for every new signal.
- [ ] Tracing spans cover new stages; correlation id end-to-end.
- [ ] Logs redact secrets/PII (verified).

**Security**
- [ ] CodeQL + dependency scan clean; SBOM generated; images signed.
- [ ] No secret in code/logs/traces; creds via secret manager.
- [ ] RBAC default-deny verified per route; `/api/*` rate-limited.
- [ ] Threat model updated for the phase.

**Data & Ops**
- [ ] Migrations forward + rollback tested; deploy ordering documented.
- [ ] Backup/restore rehearsed; RPO/RTO met in a game-day.
- [ ] Retention/erasure jobs verified.
- [ ] Runbooks updated for new failure modes.

**Docs**
- [ ] ADRs for new decisions; affected `docs/*` updated.

Meeting this checklist is what makes a phase "production-grade," not merely "feature-complete."
