# Runbook: Disaster Recovery

Targets (default; tighten per SLA): **RPO ≤ 5 min**, **RTO ≤ 30 min** single-region /
≤ 5 min with a warm standby. See [production readiness §dr](../../17-production-readiness.md#dr--disaster-recovery).

## What holds state

| Store | Role | Loss impact |
|-------|------|-------------|
| MongoDB | system of record (config, usage log, rollups, audit, alerts) | authoritative — must be backed up |
| Redis | cache, rate-limit + **spend counters**, event stream (`promptshield:events`) | cache expendable; counters re-seeded by hand from Mongo rollups (step 6); unacked stream entries replay |

## Backups

- **MongoDB:** scheduled snapshots + PITR via oplog (managed Atlas backup or `mongodump` +
  oplog tailing). Verify a restore monthly.
- **Redis:** AOF (`appendonly yes`, set in prod compose) for the event stream + counters.
  Cache needs no backup.
- **Config/secrets:** infra-as-code (this Helm chart) + secret manager; never in a snapshot.

## Restore (single region)

1. Provision MongoDB and Redis (the chart doesn't bundle them), recreate the Secret holding
   `JWT_SECRET` + `DASHBOARD_ADMIN_PASSWORD`, then install the chart:
   `helm install promptshield deploy/helm/promptshield --set existingSecret=<secret-name>`.
2. Restore MongoDB from the latest snapshot (+ replay oplog to the failure point).
3. Start Redis (empty is fine — the cache repopulates; spend counters restart at zero, see step 6).
4. Bring up **workers first** (`ROLE=worker`) so the event stream drains, then the gateway
   (`ROLE=gateway`).
5. Verify: `GET /health`, a `POST /v1/chat`, and that `/api/analytics/overview` returns data.
6. Re-seed budget spend counters before relying on hard caps. There is no automated reconcile
   job yet: counters live only in Redis, so after a Redis loss they restart at zero and hard
   budgets under-count for the rest of the period. Keys are `budget:<budgetId>:<YYYY-MM>`
   (monthly) or `budget:<budgetId>:<YYYY-MM-DD>` (daily, UTC), holding integer micro-units. For
   each budget (`GET /api/budgets`), read the period's spend from
   `GET /api/analytics/cost?from=<period start>&to=<today>&groupBy=projectId` (`costMicros`: sum
   every row for an org-wide budget, or take the budget's project row) and write it back:

   ```bash
   redis-cli SET budget:<budgetId>:2026-11 <costMicros> EX 3456000   # monthly (40 d TTL); daily: EX 172800
   ```

## Region failover (active-passive)

1. Promote the standby MongoDB replica (or restore latest cross-region snapshot).
2. Point `MONGO_URI` / `REDIS_URL` at the standby region; redeploy gateway + workers.
3. Update DNS / global load balancer to the standby ingress.
4. Cache is cold in the new region — expect a brief latency bump and higher provider spend
   until it warms.

## Verification checklist (post-recovery)

- [ ] `/health` green on all gateway replicas.
- [ ] A chat round-trips; usage row appears (workers consuming the stream).
- [ ] Rollups current (aggregator lag < 60s).
- [ ] Spend counters reconciled; budgets re-armed.
- [ ] Event DLQ (`promptshield:events:dlq`) inspected for anything dropped during the outage.
- [ ] Alerts firing/clearing as expected.

## Related runbooks

Redis outage, budget runaway, DLQ growth, and consumer lag are in
[production readiness §runbooks](../../17-production-readiness.md#runbooks--operational-runbooks).
