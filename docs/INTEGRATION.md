# Integration Manual

How to point your apps at PromptShield. You send AI requests to the gateway instead of directly to
OpenAI/Anthropic/etc.; PromptShield authenticates, scans, budgets, caches, routes, meters, and forwards
them — then gives you dashboards, cost analytics, and audit across every provider.

- **Base URL:** `http://<host>:8080` (default) — call it `PROMPTSHIELD_URL` below.
- **Auth:** a `psk_` API key in `Authorization: Bearer <key>` or `x-api-key: <key>`.
- **Wire formats:** native, **OpenAI-compatible**, and **Anthropic-compatible** — pick whichever your
  existing code already speaks.

---

## Contents
1. [Authentication](#authentication)
2. [Three ways to integrate](#three-ways-to-integrate)
3. [Selecting provider + model](#selecting-provider--model)
4. [Streaming](#streaming)
5. [Embeddings](#embeddings)
6. [Multi-provider routing & fallback](#multi-provider-routing--fallback)
7. [Prompt caching](#prompt-caching)
8. [Security & data protection](#security--data-protection)
9. [Rate limits](#rate-limits)
10. [Errors](#errors)
11. [Endpoint reference](#endpoint-reference)

---

## Authentication

Every `/v1/*` and `/api/*` call needs a credential, sent either way:

```
Authorization: Bearer psk_your_key_here
x-api-key: psk_your_key_here          # the header Anthropic SDKs send
```

If both are sent, the Bearer token wins. A missing or invalid credential returns `401`.

**Getting a key:**
- **Local/dev:** memory mode auto-seeds `psk_dev_local` (owner role). Use it immediately. It isn't
  seeded when `NODE_ENV=production` (the Docker image default).
- **Real deployments:** an admin mints per-app keys in the dashboard (**API Keys** page) or via
  `POST /api/keys`. The secret is shown **once** at creation. Each key carries a role
  (`owner` > `admin` > `member` > `viewer`), scopes (`chat` / `embeddings` / `completions`), an
  optional expiry, and an optional provider allowlist that applies to every routing candidate and
  workflow step.

**Humans** sign in to the dashboard with email + password: `POST /api/auth/login {"email","password"}`
returns `{token, expiresAt, user}` — a short-lived session token (`SESSION_TTL_HOURS`, default 12) used
as a Bearer token on `/api/*`. Login is throttled to 20 attempts/min per client IP and 10/min per
account; beyond that it returns `429` with `Retry-After`. You never paste a `psk_` key into the
dashboard.

---

## Three ways to integrate

All three run the identical pipeline (auth → rate-limit → **security scan** → cache → budget → route →
forward → meter). Choose by what your code already uses.

### A. OpenAI-compatible — `POST /v1/chat/completions`

Change only `base_url` + `api_key` in an existing OpenAI integration:

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8080/v1", api_key="psk_dev_local")

resp = client.chat.completions.create(
    model="openai/gpt-4o-mini",                       # "provider/model" — see below
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

```javascript
import OpenAI from "openai";
const client = new OpenAI({ baseURL: "http://localhost:8080/v1", apiKey: "psk_dev_local" });
const r = await client.chat.completions.create({
  model: "anthropic/claude-sonnet-5-5",
  messages: [{ role: "user", content: "Hello!" }],
});
console.log(r.choices[0].message.content);
```

Returns the standard `chat.completion` envelope, plus a namespaced `promptshield` block:

```jsonc
{
  "id": "chatcmpl-req_…",
  "object": "chat.completion",
  "created": 1785413491,
  "model": "gpt-4o-mini",
  "choices": [{ "index": 0, "message": { "role": "assistant", "content": "…" },
               "finish_reason": "stop", "logprobs": null }],
  "usage": { "prompt_tokens": 3, "completion_tokens": 8, "total_tokens": 11 },
  "promptshield": { "provider": "openai", "cache_hit": false,
                    "cost": { "amount_micros": 0, "currency": "USD" }, "latency_ms": 10 }
}
```

### B. Anthropic-compatible — `POST /v1/messages`

```python
from anthropic import Anthropic

client = Anthropic(base_url="http://localhost:8080", api_key="psk_dev_local")   # sent as x-api-key

msg = client.messages.create(
    model="anthropic/claude-sonnet-5-5",
    max_tokens=256,                                   # required by the Anthropic API
    system="You are concise.",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(msg.content[0].text)
```

Returns the Anthropic `message` envelope (`content: [{type:"text", text}]`, `stop_reason`,
`usage:{input_tokens, output_tokens}`) plus a `promptshield` block. Streaming emits Anthropic's named
events (`message_start` → `content_block_delta` → `message_stop`).

### C. Native — `POST /v1/chat`

Provider-agnostic and the most explicit (supports routing, prompt templates, and prompt
optimization):

```bash
curl -X POST "$PROMPTSHIELD_URL/v1/chat" \
  -H "Authorization: Bearer psk_dev_local" \
  -H "Content-Type: application/json" \
  -d '{
    "provider": "openai",
    "model": "gpt-4o-mini",
    "messages": [{"role": "user", "content": "Hello!"}],
    "params": { "temperature": 0, "max_tokens": 256 }
  }'
```

```jsonc
{
  "id": "req_…", "provider": "openai", "model": "gpt-4o-mini",
  "message": { "role": "assistant", "content": "…" },
  "usage": { "prompt_tokens": 5, "completion_tokens": 10, "total_tokens": 15, "estimated": false },
  "cost": { "amount": 0, "currency": "USD" },
  "cache": { "hit": false }, "finish_reason": "stop", "latency_ms": 12
}
```

Native request fields: `provider?`, `model`, `messages[]` (string `content`),
`params{temperature,max_tokens,top_p,stop,stream,optimize}`, `routing{strategy,candidates}`,
`prompt_template{id,variables}`, `metadata` (free-form; `metadata.user` makes a template's A/B variant
sticky per end user).

### Compatibility limits

The compatible endpoints translate the **text chat** subset of each API:

- **Passed through:** messages (text), system prompt, `temperature`, `top_p`, `max_tokens`
  (`max_completion_tokens`), `stop`, `stream` (+ OpenAI `stream_options.include_usage`).
- **Not proxied:** tools / function calling, `response_format` (JSON mode / structured outputs),
  `n` > 1, logprobs. They're accepted but ignored rather than rejected.
- **Content is flattened to text:** image, audio, and file parts are dropped from multi-part
  `content`, so vision requests reach the model as text only.

If you depend on tools or images, call the provider directly for those requests (or route them through
another gateway) and keep PromptShield for text traffic.

---

## Selecting provider + model

The native endpoint takes an explicit `provider`. The OpenAI/Anthropic endpoints only carry `model`,
so PromptShield resolves the provider in this order:

1. a `provider` field in the body (extension),
2. an `X-PromptShield-Provider: <name>` header,
3. a **`provider/model` slug** — used only when the first segment is a **registered provider** (so real
   model names that contain `/`, like `meta-llama/llama-3.1-8b`, stay intact),
4. the gateway's `DEFAULT_PROVIDER`.

```bash
# slug
-d '{"model":"openrouter/meta-llama/llama-3.1-8b-instruct","messages":[…]}'
# header
-H "X-PromptShield-Provider: groq"  -d '{"model":"llama-3.1-8b-instant","messages":[…]}'
```

**Providers:** `openai`, `anthropic`, `gemini`, `deepseek`, `groq`, `fireworks`, `together`,
`openrouter`, `vllm`, `ollama`, `gmi`, `dashscope`, `siliconflow`, `moonshot`, `mock`. Each needs a
`<PROVIDER>_API_KEY` on the gateway (except local `vllm`/`ollama`/`mock`). List models with
`GET /v1/models` (static catalog) or `GET /api/models/live?provider=<name>` (the provider's live list).

Pricing comes from the static catalog. A model that isn't in it (e.g. a live-discovered OpenRouter
model) still works but is flagged `pricingUnknown` and metered at $0 — and is rejected under a blocking
budget, which can't be enforced without a price.

---

## Streaming

Set `stream: true`. Each surface streams in its own native format, so SDK stream helpers work
unchanged:

| Endpoint | Format |
|---|---|
| `/v1/chat/completions` | OpenAI SSE: `data: {…chat.completion.chunk…}` … `data: [DONE]`. Add `stream_options.include_usage` for a final usage frame. |
| `/v1/messages` | Anthropic named events: `message_start` → `content_block_start` → `content_block_delta*` → `content_block_stop` → `message_delta` → `message_stop`. |
| `/v1/chat` | Simple SSE: `data: {"delta":"…"}` … terminal `{"delta":"","usage":{…}}` … `data: [DONE]`. |

```python
stream = client.chat.completions.create(model="openai/gpt-4o-mini",
    messages=[{"role": "user", "content": "Count to 5"}], stream=True)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="")
```

- Streams are scanned, budgeted, and metered like non-streaming calls, but **not cached**.
- An error **before the first token** (security block, budget, provider failure) returns a normal
  HTTP error status and envelope. After the first token the status line is already sent, so a failure
  arrives in-stream as an error event.
- A provider that fails before the first token falls back to the next routing candidate. Once a token
  has been sent there's no failover — switching would duplicate content.
- The provider's real finish reason passes through (e.g. `length` when `max_tokens` truncates).
- If the client disconnects, the upstream call is cancelled and only the tokens actually streamed are
  metered.

---

## Embeddings

`POST /v1/embeddings` (OpenAI-style input; needs the key's `embeddings` scope). Inputs are
security-scanned and budget-metered like chat. The provider comes from the `provider` field, else
`DEFAULT_PROVIDER` — this endpoint has no `provider/model` slug or `X-PromptShield-Provider` header,
so an OpenAI SDK's `client.embeddings.create(...)` goes to the default provider.

```bash
curl -X POST "$PROMPTSHIELD_URL/v1/embeddings" \
  -H "Authorization: Bearer psk_dev_local" -H "Content-Type: application/json" \
  -d '{"provider":"openai","model":"text-embedding-3-small","input":["hello","world"]}'
```

---

## Multi-provider routing & fallback

Give the native endpoint a set of candidates and a strategy; the gateway orders them and tries each
with per-candidate retry (`RETRY_MAX`, on timeouts, `429` and `5xx`) + cross-provider fallback:

```jsonc
{
  "model": "gpt-4o",
  "messages": [{ "role": "user", "content": "…" }],
  "routing": {
    "strategy": "cheapest",                 // explicit | cheapest | fastest | fallback | balanced
    "candidates": [
      { "provider": "openai",     "model": "gpt-4o-mini" },
      { "provider": "deepseek",   "model": "deepseek-flash" },
      { "provider": "groq",       "model": "llama-3.1-8b-instant" }
    ]
  }
}
```

If the first candidate is down/over-quota, PromptShield fails over automatically; the response's
`provider`/`promptshield.provider` tells you who actually served it. Candidates outside the key's
provider allowlist are dropped (`403` if none remain). A provider's circuit breaker opens only on
server-side failures (`5xx`, timeouts, network errors) — a caller's `4xx` doesn't trip it.

---

## Prompt caching

Identical **deterministic** requests (temperature `0` or unset, not streamed) are served from cache —
near-zero latency and `cost.amount: 0`. The response marks it (`cache.hit: true` /
`promptshield.cache_hit`). Scope (`global`/`org`/`project`) and TTL are configured on the gateway.
Enable `CACHE_SEMANTIC` to also match near-duplicate prompts by embedding similarity (same provider,
model, and params only).

---

## Security & data protection

Every request's messages are scanned **before** they reach the provider (the scan is inside the
gateway, so template-rendered and workflow prompts are covered too). Behavior depends on the effective
policy:

| Mode (`SECURITY_ON_VIOLATION`) | Secrets / PII | Prompt injection |
|---|---|---|
| `redact` (default) | Replaced with `[REDACTED:<category>]` **before forwarding**; the request proceeds. | Blocked — **HTTP 422** `SECURITY_BLOCKED` (an injection can't be safely redacted). |
| `block` | Request rejected — **HTTP 422** `SECURITY_BLOCKED`. | Blocked — **HTTP 422**. |
| `log` | Forwarded unchanged; the event is recorded. | Forwarded unchanged; the event is recorded. |

Detection covers API keys/tokens (~40 formats), private keys, connection strings, and structured
national/financial IDs across ~20 countries (credit cards, SSN, Aadhaar, IBAN, …), with optional
sidecars for multilingual PII, exhaustive secret scanning, and model-grade injection detection.
Blocked/redacted events appear on the dashboard's **Security** page; blocked requests are not in the
request log. Set `SECURITY_SCAN_RESPONSES=true` to also scrub what the model sends back.

---

## Rate limits

Data-plane responses carry standard headers:

```
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 97
X-RateLimit-Reset: 42
```

Exceeding the limit returns **HTTP 429** `RATE_LIMITED` with a `Retry-After`. The data-plane limit
(`RATE_LIMIT_RPM`, default 100/min) is per API key and adjustable per org at runtime. The control plane
has its own per-key limit (`API_RATE_LIMIT_RPM`, default 600/min), and login has the per-IP/per-account
throttle described under [Authentication](#authentication).

---

## Errors

Uniform JSON envelope on every failure; `correlationId` matches the `X-PromptShield-Correlation-Id`
response header:

```json
{ "error": { "type": "security_blocked",
             "message": "request blocked by security policy (detected: prompt_injection)",
             "code": "SECURITY_BLOCKED",
             "correlationId": "req_…" } }
```

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `INVALID_REQUEST` | Malformed JSON / validation failure. |
| 401 | `UNAUTHORIZED` | Missing, invalid, or expired API key / session token. |
| 402 | `BUDGET_EXCEEDED` | Org/project spend cap reached (a **gateway** cap, not the provider's billing). |
| 403 | `FORBIDDEN` | Role too low, missing scope, provider outside the key's allowlist, or acting on a higher-ranked user/key. |
| 404 | `NOT_FOUND` | Unknown route or resource. |
| 409 | `ALREADY_LABELLED` | You already labelled this security event. |
| 422 | `SECURITY_BLOCKED` | Blocked by the security policy (an injection under `redact`/`block`, or any finding under `block`). |
| 429 | `RATE_LIMITED` | Rate limit or login throttle hit (see `Retry-After`). |
| 500 | `INTERNAL_ERROR` | Unexpected gateway error. |
| 502 | `PROVIDER_ERROR` | Upstream provider returned an error (after retries/fallback). |
| 503 | `PROVIDER_UNAVAILABLE` | Provider unavailable — e.g. its circuit breaker is open. |
| 504 | `PROVIDER_TIMEOUT` | Provider didn't answer within `PROVIDER_TIMEOUT_MS`. |

Request bodies are capped at 2 MB (larger bodies get `413`). Use `correlationId` to find the request
on the dashboard **Logs** page (one-click **✨ Explain with AI** gives a plain-language cause + fix).

---

## Endpoint reference

Every route except `/health` and `/api/auth/login` requires a credential (see
[Authentication](#authentication)). Data-plane routes check the key's **scope**; control-plane routes
check its **role** (`viewer` = any authenticated caller).

### Data plane (`/v1/*`)

| Method | Path | Scope | Purpose |
|---|---|---|---|
| `POST` | `/v1/chat` | `chat` | Native chat (routing, templates, optimization). |
| `POST` | `/v1/chat/completions` | `chat` | OpenAI-compatible chat. |
| `POST` | `/v1/messages` | `chat` | Anthropic-compatible messages. |
| `POST` | `/v1/embeddings` | `embeddings` | Embeddings (OpenAI-style input). |
| `POST` | `/v1/workflows/run` | `chat` | Sequential multi-step chat chains (`{{previous}}` threading, max 10 steps). |
| `POST` | `/v1/audio/transcriptions` | `chat` | Whisper-style transcription, multipart passthrough (`?provider=openai` or `groq`). |
| `GET`  | `/v1/models` | — | Model catalog (OpenAI list shape). |
| `GET`  | `/v1/providers` | — | Registered providers + capabilities. |
| `GET`  | `/health` | public | Liveness. |

### Control plane (`/api/*`)

| Method | Path | Min role | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/login` | public | Email + password → session token (throttled). |
| `GET` | `/api/auth/me` | viewer | The calling principal (user, org, project, role, scopes). |
| `GET` | `/api/meta` | viewer | Gateway feature/config snapshot (backends, configured providers; no secrets). |
| `GET` | `/api/providers` | viewer | Registered providers + capabilities. |
| `GET` | `/api/models` | viewer | Static model catalog with pricing. |
| `GET` | `/api/models/live` | viewer | A provider's live model list (`?provider=`), falling back to the catalog. |
| `GET` | `/api/analytics/overview` | viewer | KPIs for a date range (`?from=&to=`, default last 30 days). |
| `GET` | `/api/analytics/usage` | viewer | Requests + tokens per day. |
| `GET` | `/api/analytics/cost` | viewer | Cost by `?groupBy=provider\|projectId\|userId\|model`. |
| `GET` | `/api/analytics/latency` | viewer | Latency: average, p95, p99, max. |
| `GET` | `/api/analytics/forecast` | viewer | Month-end spend forecast. |
| `GET` | `/api/analytics/top-requests` | viewer | Most expensive requests. |
| `GET` | `/api/analytics/top-teams` | viewer | Top projects by spend. |
| `GET` | `/api/logs` | viewer | Request log (filters + cursor pagination). |
| `POST` | `/api/logs/explain` | member | AI explanation of a failed request (cause + fix). |
| `GET` | `/api/budgets` | viewer | List budgets. |
| `POST` | `/api/budgets` | admin | Create a budget (`window`, `limitUsd`, `onExceed`, `thresholds`, optional `projectId`). |
| `GET` | `/api/alerts` | viewer | Alerts for your org plus global provider-health / low-credit alerts. |
| `PATCH` | `/api/alerts/:id` | member | Acknowledge or resolve an alert. |
| `GET` | `/api/audit-logs` | admin | Audit log of administrative actions. |
| `GET` | `/api/security/events` | viewer | Security events (category, action, redacted sample). |
| `POST` | `/api/security/events/:id/feedback` | member | Label an event `tp`/`fp` for adaptive thresholds (one vote per user). |
| `GET` | `/api/security/thresholds` | viewer | Learned per-category redact thresholds. |
| `POST` | `/api/security/thresholds/:category/reset` | owner | Reset a learned threshold to the default. |
| `POST` | `/api/security/analyze` | viewer | Prompt risk analysis (score + recommendation). |
| `GET` | `/api/health/providers` | viewer | Provider health (status, latency). |
| `GET` | `/api/billing/providers` | viewer | Provider + AI-service credit balances. |
| `GET` | `/api/export/chargeback` | admin | Chargeback export (`?format=csv`, default JSON). |
| `POST` | `/api/erasure` | owner | Right to erasure: delete a user's raw request rows (`{"userId"}`). |
| `GET` | `/api/prompts` | viewer | Prompt templates. |
| `POST` | `/api/prompts` | admin | Create a template with weighted A/B variants. |
| `GET` | `/api/eval/scorecards` | viewer | Eval scorecards. |
| `POST` | `/api/eval/run` | admin | Run the eval suite against `targets`. |
| `POST` | `/api/compare` | member | Run one prompt across 2–6 provider/model targets (real calls). |
| `GET` | `/api/keys` | admin | List API keys (prefix only). |
| `POST` | `/api/keys` | admin | Create a key; the secret is returned once. |
| `DELETE` | `/api/keys/:id` | admin | Revoke a key (immediate). |
| `GET` | `/api/settings/policy` | viewer | Effective runtime policy. |
| `PUT` | `/api/settings/policy` | admin | Update the org policy overlay (rate limit, cache, security). |
| `GET` | `/api/users` | admin | List dashboard users. |
| `POST` | `/api/users` | admin | Create a dashboard user. |
| `DELETE` | `/api/users/:id` | admin | Delete a dashboard user. |

Role caps: you can't create a key or user with a role above your own, and you can't revoke or delete
one whose role outranks yours.
