# 8. Middleware Pipeline

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

The pipeline is a **chain of responsibility**: an ordered list of middleware, each able to
enrich the `RequestContext`, short-circuit with a typed error, or pass control on. Order is
deliberate — cheap rejections run before expensive work, and nothing hits a provider before
policy has passed.

## 8.1 The `Middleware` port

```ts
interface Middleware {
  readonly name: string;
  readonly stage: PipelineStage;            // for ordering + observability
  handle(ctx: RequestContext, next: () => Promise<void>): Promise<void>;
}
```

Middleware are DI-constructed (they receive services/ports), so they are unit-testable in
isolation and swappable. The pipeline is assembled once at boot from config, which means the
order and set are data, not hard-coded — operators can disable or reorder stages, and
contributors can insert new ones (see [plugin system](12-plugin-system.md)).

## 8.2 Order (data plane, `POST /v1/chat`)

```mermaid
flowchart LR
    A[request-context] --> B[authenticate] --> C[authorize] --> D[rate-limit]
    D --> E[budget-guard] --> F[security-scan] --> G[cache-lookup]
    G -->|hit| Z[respond + emit cache.hit]
    G -->|miss| H[dispatch to ChatService]
    H --> I[cache-store] --> J[respond]
    subgraph always
      K[error-handler wraps all]
    end
```

| # | Middleware | Stage | Short-circuits with | Uses |
|---|-----------|-------|---------------------|------|
| 1 | `request-context` | ingress | `400` | correlation id, timer, body validation |
| 2 | `authenticate` | auth | `401` | `ApiKeyRepository` (Redis-cached), `AuthStrategy` |
| 3 | `authorize` | auth | `403` | key scopes vs route/provider |
| 4 | `rate-limit` | policy | `429` | `RateLimiter` (Redis) |
| 5 | `budget-guard` | policy | `402` | `BudgetService`, `countTokens` estimate |
| 6 | `security-scan` | policy | `422` (or mutate) | `SecurityService` detectors |
| 7 | `cache-lookup` | cache | returns early on hit | `CacheStore` |
| — | *ChatService* | core | provider errors | adapter registry |
| 8 | `cache-store` | cache | — (best effort) | `CacheStore` |
| 9 | `error-handler` | wrap | maps all errors | typed-error → HTTP |

Global middleware also present: request logging, CORS, body limits, gzip, security headers
(helmet). These wrap the chain; the table above is the domain-specific core.

## 8.3 Stage semantics

- **request-context** — parses/validates the DTO, creates `RequestContext`, starts the
  latency timer, attaches a child logger bound to the correlation id.
- **authenticate** — extracts `psk_...`, looks up the hashed key (cache→Mongo), loads
  org/project/user and the **effective policy** once, stores all on `ctx`.
- **authorize** — checks the key's scopes and `allowedProviders` against the request.
- **rate-limit** — atomically consumes from the token bucket for the tightest applicable
  scope (user < project < org); sets `X-RateLimit-*`; emits `ratelimit.exceeded` on reject.
- **budget-guard** — estimates request cost (`countTokens` × price), compares to remaining
  daily/monthly budget; `warn` emits `budget.threshold`, `block` rejects; increments run
  post-call in the service.
- **security-scan** — runs the configured detectors over messages; on violation applies the
  policy action (`log` → continue + emit; `redact` → mutate `ctx.request` + emit; `block` →
  `422` + emit `security.violation`).
- **cache-lookup** — computes the cache key, `GET`s Redis; on hit sets `ctx.flags.cacheHit`,
  emits `cache.hit`, and returns immediately (skips provider + budget increment).
- **cache-store** — after a successful provider call, `SET`s the normalized response with the
  policy TTL and records `cacheEntries` metadata (async).
- **error-handler** — the outermost wrapper; turns any thrown domain error into the standard
  envelope with `correlationId` and the right HTTP status.

## 8.4 Why this order

1. **Auth first** — no work for anonymous callers.
2. **Rate/budget before security/provider** — cheapest guards reject abusive traffic before
   any scanning or upstream cost.
3. **Security before cache** — a blocked prompt must never be served, cached or not; and
   redaction must happen before the key is computed so cache keys reflect the sanitized
   prompt.
4. **Cache before provider** — a hit avoids the provider call *and* the spend increment.
5. **Budget increment after the call** — actual cost is known only post-response; the
   pre-flight estimate guards, the post-flight increment settles.

## 8.5 Extensibility

- **Add a middleware:** implement `Middleware`, give it a `stage`, register it; the pipeline
  builder inserts it in stage order. Example community middleware: request signing, geo
  allow-lists, content-moderation, per-tenant header injection, response compression.
- **Per-tenant pipelines:** the effective policy can toggle optional stages (e.g. disable
  security scan for an internal project), so the same binary serves different pipelines by
  configuration.
- **Response-side middleware:** stages may also run on the way out (e.g. response security
  scan, compression) by wrapping `next()`.

The pipeline, the [request lifecycle](04-request-lifecycle.md), and the
[event flow](09-event-flow.md) are three views of the same path: the pipeline is the ordered
guard chain, the lifecycle is the stage-by-stage narrative, and the event flow is what
happens asynchronously as a side-effect of each stage.
