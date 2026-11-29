# 9. Event Flow

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

Everything that must happen *because of* a request but must not *block* it runs on an event
bus: detailed usage persistence, rollup aggregation, audit, alerting, health updates. This
keeps the hot path fast ([latency budget](04-request-lifecycle.md)) and decouples producers
from consumers so new reactions are added without touching the gateway.

## 9.1 The `EventBus` port

```ts
interface EventBus {
  publish<E extends DomainEvent>(event: E): Promise<void>;      // fire-and-forget
  subscribe<T extends EventName>(name: T, handler: Handler<T>): Unsubscribe;
}

type DomainEvent = {
  name: EventName;
  organizationId: string;
  correlationId?: string;
  occurredAt: number;
  payload: unknown;              // typed per event name
};
```

Implementations:
- **`InMemoryEventBus`** (MVP, single process) — Node `EventEmitter`; simple, no infra.
- **`RedisStreamsEventBus`** (production) — Redis Streams + consumer groups: durable,
  at-least-once, survives restarts, lets workers scale out and replay.
- Future: a `KafkaEventBus`/`NatsEventBus` behind the same port for very high throughput.

Handlers are **idempotent** (keyed by `correlationId` + event name) because delivery is
at-least-once.

## 9.2 Event catalog

| Event | Emitted by | Payload highlights | Primary consumers |
|-------|-----------|--------------------|-------------------|
| `request.received` | pipeline ingress | provider, model, sizes | (metrics) |
| `request.completed` | ChatService | usage, cost, latency, cacheHit | usage-recorder, aggregator |
| `request.failed` | ChatService/adapter | error type, partial usage | usage-recorder, alerts |
| `cache.hit` / `cache.miss` | cache middleware | keyHash, tokensSaved | aggregator (cache stats) |
| `ratelimit.exceeded` | rate-limit mw | scope, limit | alerts (repeated failures) |
| `budget.threshold` | budget-guard | window, pct (e.g. 0.8) | alerts |
| `budget.exceeded` | budget-guard | window, limit, spent | alerts (hard) |
| `security.violation` | security-scan | categories, severity, action | audit, alerts, security feed |
| `provider.health.changed` | health prober / breaker | provider, old→new status | alerts, dashboard |
| `billing.low_credits` | billing worker | provider, remaining | alerts |
| `audit.action` | control-plane services | actor, action, target, before/after | audit-recorder |
| `alert.triggered` | alert engine | type, severity, context | alert-dispatcher |

## 9.3 Producers → bus → consumers

```mermaid
flowchart LR
    subgraph Producers
      P1[ChatService]
      P2[Pipeline middleware]
      P3[Health prober]
      P4[Control-plane services]
      P5[Billing worker]
    end
    BUS[(Event Bus<br/>Redis Streams)]
    subgraph Consumers/Workers
      C1[usage-recorder<br/>-> requests]
      C2[aggregator<br/>-> costRollups / cacheEntries]
      C3[audit-recorder<br/>-> auditLogs]
      C4[alert-engine<br/>-> alerts + channels]
      C5[dashboard live<br/>WS/SSE push]
    end
    P1 & P2 & P3 & P4 & P5 --> BUS
    BUS --> C1 & C2 & C3 & C4 & C5
```

## 9.4 Key consumers

- **usage-recorder** — on `request.completed|failed`, writes one `RequestRecord`. This is the
  single writer of the usage log, so the hot path only *publishes*.
- **aggregator** — folds each request into `costRollups` (day/month × provider/project/user/
  model) and `cacheEntries` stats. Powers dashboards without scanning raw rows.
- **audit-recorder** — persists `audit.action` events append-only.
- **alert-engine** — evaluates `alertRules` against the event stream (budget, latency,
  provider down, low credits, large prompt, injection, repeated failures), dedups/throttles,
  creates/updates `alerts`, and publishes `alert.triggered`.
- **alert-dispatcher** — delivers `alert.triggered` to `AlertChannel` plugins (Slack, email,
  webhook, PagerDuty).
- **dashboard live** — optionally relays a filtered event stream to the UI over WebSocket/SSE
  for real-time tiles (live spend, health flips, firing alerts).

## 9.5 Delivery guarantees & ordering

- **At-least-once**, idempotent handlers, per-org partitioning (stream key includes
  `organizationId`) so one tenant's volume can't starve another and ordering holds within a
  tenant.
- **Backpressure:** consumer groups let workers scale horizontally; a slow consumer lags its
  own group without affecting the hot path or other consumers.
- **Failure isolation:** a crashing consumer doesn't drop events (they remain pending in the
  stream and are re-delivered); a poison event goes to a dead-letter stream after N retries.
- **Replay:** because Streams retain events, rollups can be rebuilt by replaying — useful for
  backfills and new analytics.

## 9.6 Why event-driven

- **Latency:** the response returns as soon as the provider answers; persistence/alerting
  happen after.
- **Extensibility:** a new reaction = a new subscriber, zero changes to producers. This is
  how future features (semantic-cache warmers, evaluators, A/B collectors) attach — see
  [roadmap](13-roadmap.md).
- **Resilience:** durable streams mean a control-plane or worker outage never loses usage or
  audit data; the data plane keeps serving.
