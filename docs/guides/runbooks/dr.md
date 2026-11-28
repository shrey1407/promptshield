# Runbook: Disaster Recovery

Targets (default; tighten per SLA): **RPO ≤ 5 min**, **RTO ≤ 30 min** single-region /
≤ 5 min with a warm standby. See [production readiness §dr](../../17-production-readiness.md#dr).

## What holds state

| Store | Role | Loss impact |
|-------|------|-------------|
| MongoDB | system of record (config, usage log, rollups, audit, alerts) | authoritative — must be backed up |
| Redis | cache, rate-limit + **spend counters**, event stream (`promptshield:events`) | cache expendable; counters reconcilable from Mongo; unacked stream entries replay |

## Backups

- **MongoDB:** scheduled snapshots + PITR via oplog (managed Atlas backup or `mongodump` +
  oplog tailing). Verify a restore monthly.
- **Redis:** AOF (`appendonly yes`, set in prod compose) for the event stream + counters.
  Cache needs no backup.
- **Config/secrets:** infra-as-code (this Helm chart) + secret manager; never in a snapshot.

## Restore (single region)

1. Provision infra from the Helm chart: `helm install promptshield deploy/helm/promptshield`.
2. Restore MongoDB from the latest snapshot (+ replay oplog to the failure point).
3. Start Redis (empty is fine — cache repopulates; counters rehydrate on next reconcile).
4. Bring up **workers first** (`ROLE=worker`) so the event stream drains, then the gateway
   (`ROLE=gateway`).
5. Verify: `GET /health`, a `POST /v1/chat`, and that `/api/analytics/overview` returns data.
6. Reconcile spend counters from Mongo truth (run the reconcile job) before re-enabling hard
   budgets.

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
[production readiness §runbooks](../../17-production-readiness.md#runbooks).
