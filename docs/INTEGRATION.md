# Integration Manual

How to point your apps at PromptShield. You send AI requests to the gateway instead of directly to
OpenAI/Anthropic/etc.; PromptShield authenticates, scans, budgets, caches, routes, meters, and forwards
them — then gives you dashboards, cost analytics, and audit across every provider.

- **Base URL:** `http://<host>:8080` (default) — call it `PROMPTSHIELD_URL` below.
- **Auth:** a `psk_` API key as a Bearer token on every `/v1/*` request.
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
11. [Data-plane endpoint reference](#data-plane-endpoint-reference)

---

## Authentication

Every `/v1/*` call needs a **`psk_` API key** as a Bearer token:

```
Authorization: Bearer psk_your_key_here
```

**Getting a key:**
- **Local/dev:** memory mode auto-seeds `psk_dev_local`. Use it immediately.
- **Real deployments:** an admin mints per-app keys in the dashboard (**API Keys** page) or via
  `POST /api/keys`. The secret is shown **once** at creation. Each key carries a role
  (`owner`>`admin`>`member`>`viewer`), scopes (`chat`/`embeddings`/`completions`), and an optional
  provider allowlist.

> Keys are for **apps** calling the gateway. **Humans** log into the dashboard with email + password
> (a separate session token) — you never paste a `psk_` key into the dashboard.

---

## Three ways to integrate

All three run the identical pipeline (auth → rate-limit → **security scan** → budget → cache → route →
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

client = Anthropic(base_url="http://localhost:8080", api_key="psk_dev_local")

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
  "usage": { "prompt_tokens": 5, "completion_tokens": 10, "total_tokens": 15 },
  "cost": { "amount": 0, "currency": "USD" },
  "cache": { "hit": false }, "finish_reason": "stop", "latency_ms": 12
}
```

Native request fields: `provider?`, `model`, `messages[]`, `params{temperature,max_tokens,top_p,stop,
stream,optimize}`, `routing{strategy,candidates}`, `prompt_template{id,variables}`, `metadata`.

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
`<PROVIDER>_API_KEY` on the gateway (except local `vllm`/`ollama`/`mock`). List live models with
`GET /v1/models` or `GET /api/models/live?provider=<name>`.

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

Streaming is metered and cached like non-streaming. Note: mid-stream provider failover is **not**
possible once the first token is sent (it would duplicate content); a provider that fails *before* the
first token transparently falls back to the next routing candidate.

---

## Embeddings

`POST /v1/embeddings` (OpenAI-style input):

```bash
curl -X POST "$PROMPTSHIELD_URL/v1/embeddings" \
  -H "Authorization: Bearer psk_dev_local" -H "Content-Type: application/json" \
  -d '{"provider":"openai","model":"text-embedding-3-small","input":["hello","world"]}'
```

---

## Multi-provider routing & fallback

Give the native endpoint a set of candidates and a strategy; the gateway orders them and tries each
with per-candidate retry (`RETRY_MAX`) + cross-provider fallback:

```jsonc
{
  "model": "gpt-4o",
  "messages": [{ "role": "user", "content": "…" }],
  "routing": {
    "strategy": "cheapest",                 // explicit | cheapest | fastest | fallback | balanced
    "candidates": [
      { "provider": "openai",     "model": "gpt-4o-mini" },
      { "provider": "deepseek",   "model": "deepseek-chat" },
      { "provider": "groq",       "model": "llama-3.1-8b-instant" }
    ]
  }
}
```

If the first candidate is down/over-quota, PromptShield fails over automatically; the response's
`provider`/`promptshield.provider` tells you who actually served it.

---

## Prompt caching

Identical **deterministic** requests (temperature `0` or unset) are served from cache — near-zero
latency and `cost.amount: 0`. The response marks it (`cache.hit: true` / `promptshield.cache_hit`).
Requests with `temperature > 0` are never cached. Scope (`global`/`org`/`project`) and TTL are
configured on the gateway. Enable `CACHE_SEMANTIC` to also match near-duplicate prompts by embedding
similarity.

---

## Security & data protection

Every request's messages are scanned **before** they reach the provider (the scan is inside the
gateway, so template-rendered and workflow prompts are covered too). Behavior depends on the effective
policy:

| Mode (`SECURITY_ON_VIOLATION`) | What your app sees |
|---|---|
| `redact` (default) | Detected secrets/PII are replaced with `[REDACTED:<category>]` **before forwarding**. The request proceeds. |
| `block` | The request is rejected with **HTTP 422** `SECURITY_BLOCKED`. |
| `log` | Nothing changes for the caller; the event is recorded. |

**Prompt injection always blocks (422)**, regardless of mode. Detection covers API keys/tokens (~40
formats), private keys, connection strings, and structured national/financial IDs across ~20 countries
(credit cards, SSN, Aadhaar, IBAN, …), with optional sidecars for multilingual PII, exhaustive secret
scanning, and model-grade injection detection. Blocked/redacted events appear on the dashboard's
**Security** page (not the request log). Set `SECURITY_SCAN_RESPONSES=true` to also scrub what the
model sends back.

---

## Rate limits

Data-plane responses carry standard headers:

```
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 97
X-RateLimit-Reset: 42
```

Exceeding the limit returns **HTTP 429** `RATE_LIMITED` with a `Retry-After`. The limit
(`RATE_LIMIT_RPM`) is per authenticated principal and adjustable per org at runtime.

---

## Errors

Uniform JSON envelope on every failure:

```json
{ "error": { "type": "security_blocked",
             "message": "request blocked by security policy (detected: prompt_injection)",
             "code": "SECURITY_BLOCKED",
             "correlationId": "req_…" } }
```

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `INVALID_REQUEST` | Malformed body / validation failure. |
| 401 | `UNAUTHORIZED` | Missing/invalid API key. |
| 402 | `BUDGET_EXCEEDED` | Org/project spend cap reached (a **gateway** cap, not the provider's billing). |
| 403 | `FORBIDDEN` | Key lacks the scope or provider allowlist for this call. |
| 404 | `NOT_FOUND` | Unknown resource. |
| 422 | `SECURITY_BLOCKED` | Blocked by the security policy (injection, or `block` mode). |
| 429 | `RATE_LIMITED` | Rate limit exceeded (see `Retry-After`). |
| 502 | `PROVIDER_ERROR` | Upstream provider failed (after retries/fallback). |
| 500 | `INTERNAL_ERROR` | Unexpected gateway error. |

Use `correlationId` to find the request on the dashboard **Logs** page (one-click **✨ Explain with AI**
gives a plain-language cause + fix).

---

## Data-plane endpoint reference

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/v1/chat` | Native chat (routing, templates, optimization). |
| `POST` | `/v1/chat/completions` | OpenAI-compatible chat. |
| `POST` | `/v1/messages` | Anthropic-compatible messages. |
| `POST` | `/v1/embeddings` | Embeddings (OpenAI-style input). |
| `POST` | `/v1/workflows/run` | Sequential multi-step chat chains (`{{previous}}` threading). |
| `POST` | `/v1/audio/transcriptions` | Whisper-style transcription. |
| `GET`  | `/v1/models` | Model catalog (OpenAI-list shape). |
| `GET`  | `/v1/providers` | Registered providers + capabilities. |
| `GET`  | `/health` | Liveness (no auth). |

Admin/analytics live under `/api/*` — see [API design](06-api-design.md).
