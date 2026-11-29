# 6. API Design

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.
>
> For the routes and roles that actually ship, see the
> [endpoint reference](INTEGRATION.md#endpoint-reference).

Two API surfaces:

- **Data plane `/v1/*`** — provider-agnostic inference. Called by company apps with an API
  key. High volume, stable contract.
- **Control plane `/api/*`** — administration + analytics. Called by the dashboard (and CI)
  with a session/admin token. Read-heavy.

Conventions: JSON, `snake_case` bodies on `/v1/*` (to feel familiar to OpenAI users),
`camelCase` on `/api/*`. Auth via `Authorization: Bearer <token>`. Every response carries
`X-PromptShield-Correlation-Id`. Errors share one envelope.

## 6.1 Error envelope

```json
{ "error": { "type": "budget_exceeded", "message": "Monthly budget reached",
             "code": "BUDGET_EXCEEDED", "correlationId": "req_01J..." } }
```

| type | HTTP | Meaning |
|------|------|---------|
| `invalid_request` | 400 | malformed body / unknown model |
| `unauthorized` | 401 | missing/invalid API key |
| `forbidden` | 403 | key scope disallows action/provider |
| `security_blocked` | 422 | security policy blocked the prompt |
| `rate_limited` | 429 | rate or token window exceeded (`Retry-After`) |
| `budget_exceeded` | 402 | hard budget cap reached |
| `provider_error` | 502 | upstream provider failed |
| `provider_unavailable` | 503 | no healthy provider/model |
| `provider_timeout` | 504 | upstream timed out |

## 6.2 Data plane — `/v1/*`

### `POST /v1/chat`
The primary endpoint.

Request:
```json
{
  "provider": "openai",
  "model": "gpt-4o",
  "messages": [
    { "role": "system", "content": "You are helpful." },
    { "role": "user", "content": "Summarize this." }
  ],
  "params": { "temperature": 0.2, "max_tokens": 512, "stream": false },
  "metadata": { "app": "slack-bot", "feature": "summarize", "user_ref": "u_123" },
  "cache": { "enabled": true, "ttl": 3600 },
  "routing": { "strategy": "explicit" }
}
```

Response:
```json
{
  "id": "req_01J...",
  "provider": "openai",
  "model": "gpt-4o",
  "message": { "role": "assistant", "content": "..." },
  "usage": { "prompt_tokens": 120, "completion_tokens": 88, "total_tokens": 208 },
  "cost": { "amount": 0.0021, "currency": "USD" },
  "cache": { "hit": false },
  "finish_reason": "stop",
  "latency_ms": 742
}
```

- `provider` may be omitted once routing strategies exist (`routing.strategy` =
  `cheapest|fastest|fallback`); MVP requires it (`explicit`).
- `metadata` is free-form and is indexed on the `RequestRecord` for analytics segmentation.
- `stream: true` returns **SSE** with `data:` lines of normalized chunks, ending with
  `data: [DONE]`.

### Other data-plane routes
| Method + path | Purpose |
|---------------|---------|
| `POST /v1/embeddings` | provider-agnostic embeddings |
| `POST /v1/completions` | legacy text completion (adapters that support it) |
| `GET /v1/models` | models available to this key (union across enabled providers) |
| `GET /v1/providers` | providers enabled for this org + live health summary |

## 6.3 Control plane — `/api/*`

Grouped by dashboard section. All scoped to the caller's organization.

**Tenancy & access**
```
GET/POST/PATCH/DELETE  /api/organizations[/:id]
GET/POST/PATCH/DELETE  /api/projects[/:id]
GET/POST/PATCH/DELETE  /api/users[/:id]
GET/POST               /api/api-keys           # POST returns secret ONCE
DELETE                 /api/api-keys/:id        # revoke
```

**Providers & health**
```
GET/POST/PATCH/DELETE  /api/providers[/:id]     # provider configs + credentials
GET                    /api/health/providers    # comparison table
GET                    /api/health/providers/:provider/history
```

**Analytics** (all accept `?from&to&groupBy&projectId&provider&model&userId`)
```
GET /api/analytics/overview        # headline KPIs
GET /api/analytics/usage           # tokens/requests over time
GET /api/analytics/cost            # cost by day/month/provider/project/user/model
GET /api/analytics/forecast        # projected month-end spend
GET /api/analytics/top-prompts     # most expensive prompts
GET /api/analytics/top-teams       # most expensive projects/teams
GET /api/analytics/latency         # avg/p95 latency
```

**Governance**
```
GET/POST/PATCH  /api/policies        # rate-limit + security + cache policy
GET/POST/PATCH  /api/budgets
GET             /api/security/events # violation feed
GET/POST/PATCH  /api/security/rules
GET/POST/PATCH  /api/alerts/rules
GET/PATCH       /api/alerts          # firing/ack/resolve
GET             /api/cache/stats      # hit rate, tokens/cost saved
DELETE          /api/cache            # purge (scoped)
GET             /api/audit-logs
GET             /api/logs             # request log explorer (from `requests`)
GET/PATCH       /api/settings
GET             /api/billing/providers  # balances/credits where available
```

## 6.4 Pagination, filtering, versioning

- **Pagination:** cursor-based (`?limit&cursor`) on high-volume lists (`/api/logs`,
  `/api/audit-logs`, `/api/security/events`); `nextCursor` in the response.
- **Time ranges:** ISO-8601 `from`/`to`; server clamps to retention window.
- **Versioning:** URL-prefixed (`/v1`, `/api` implicitly v1). Breaking changes → `/v2`.
  Adapters can advertise capabilities so `/v1/models` reflects reality per provider.
- **Idempotency:** optional `Idempotency-Key` header on `/v1/*` writes, backed by Redis.
- **Rate-limit headers:** `X-RateLimit-Limit/Remaining/Reset` on `/v1/*` responses.

## 6.5 Client SDK (`packages/sdk`)

A thin typed wrapper so apps don't hand-roll HTTP:
```ts
const shield = new PromptShield({ baseUrl, apiKey });
const res = await shield.chat({ provider: "anthropic", model: "claude-...",
                                messages, metadata: { app: "web" } });
```
The SDK mirrors `/v1/*` exactly and is generated from the same DTO types in
`packages/shared`, keeping client and server contracts in lockstep. An OpenAI-compatible
shim (`/v1/chat/completions` passthrough) is a roadmap item so existing OpenAI SDKs can point
at PromptShield by changing only the base URL.
