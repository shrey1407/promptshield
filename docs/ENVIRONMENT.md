# Environment Reference

Every environment variable PromptShield reads, its default, and what it does. The **authoritative
source** is [`apps/gateway/src/config.ts`](../apps/gateway/src/config.ts) (Zod-validated — the gateway
**fails fast at boot** on an invalid value, never starts half-configured). A ready-to-copy file lives
at [`.env.example`](../.env.example).

> **Zero-config default.** With no `.env` at all the gateway runs on in-memory backends, seeds a dev
> API key (`psk_dev_local`) and a dashboard admin login, and serves the `mock` provider. Set only what
> you need.

Booleans accept `true`/`false` (any value other than `false` is treated as true). Durations are in the
unit named by the variable (`_MS`, `_SECONDS`, `_HOURS`).

---

## Core

| Variable | Default | Description |
|---|---|---|
| `NODE_ENV` | `development` | `production` turns on secure-by-default boot checks: the gateway refuses a default or weak `DASHBOARD_ADMIN_PASSWORD` and doesn't seed the public `psk_dev_local` key. The Docker image sets it. |
| `PORT` | `8080` | HTTP listen port. |
| `LOG_LEVEL` | `info` | `fatal` \| `error` \| `warn` \| `info` \| `debug` \| `trace`. |
| `DEFAULT_PROVIDER` | `mock` | Provider used when a request doesn't specify one. Set to `openai`, `anthropic`, … in production. |

## Backends (storage, cache, events)

Everything defaults to **in-memory** (no infrastructure required). Switch to Mongo/Redis for
persistence and horizontal scale.

| Variable | Default | Description |
|---|---|---|
| `STORAGE` | `memory` | `memory` \| `mongo`. System of record (orgs, keys, requests, budgets, …). |
| `CACHE` | `memory` | `memory` \| `redis`. Prompt cache + rate-limit + spend counters. |
| `EVENT_BUS` | `memory` | `memory` \| `redis`. `redis` = durable Redis Streams (required to split roles). |
| `ROLE` | `all` | `all` (HTTP + workers) \| `gateway` (HTTP only) \| `worker` (workers only). Splitting requires `EVENT_BUS=redis`. |
| `MONGO_URI` | `mongodb://localhost:27017` | Mongo connection string (when `STORAGE=mongo`). |
| `MONGO_DB` | `promptshield` | Mongo database name. |
| `REDIS_URL` | `redis://localhost:6379` | Redis URL (when `CACHE=redis` or `EVENT_BUS=redis`). |

## Authentication

Two planes: **apps** authenticate with `psk_` API keys on `/v1/*`; **humans** log into the dashboard
(session JWT) for `/api/*`. See the [Integration Manual](INTEGRATION.md#authentication).

| Variable | Default | Description |
|---|---|---|
| `AUTH_STRATEGY` | `both` | `both` (psk_ keys **and** dashboard JWTs) \| `apikey` (keys only, locks out the dashboard login) \| `jwt` (JWT only). |
| `JWT_SECRET` | *(ephemeral random + warning)* | HS256 secret signing dashboard session tokens. Unset → a random per-process secret (sessions reset on restart, not shared across replicas). When set it must be ≥32 chars and not a placeholder, or the gateway refuses to boot. Generate: `openssl rand -hex 32`. **Required for any multi-replica deployment.** |
| `DASHBOARD_ADMIN_EMAIL` | `admin@promptshield.local` | Seeded dashboard admin login (every boot, all storage modes; not on `ROLE=worker`). |
| `DASHBOARD_ADMIN_PASSWORD` | `admin` *(dev only)* | Admin password, reset to this value on each boot. The default logs a warning; with `NODE_ENV=production` the gateway refuses to boot unless it's ≥8 chars and not `admin`. `POST /api/auth/login` is throttled to 20 attempts/min per IP and 10/min per account (then `429` + `Retry-After`). |
| `SESSION_TTL_HOURS` | `12` | Dashboard session-token lifetime. |
| `PROMPTSHIELD_DEV_KEY` | `psk_dev_local` | Owner-role `psk_` key seeded at boot in memory mode (and by `pnpm seed`). Under `NODE_ENV=production` the boot-time seed skips the public default; create keys from the dashboard instead. |

## Provider credentials

Credentials follow a **naming convention** — no per-provider config needed. For a provider named
`<name>`, uppercase it and replace non-alphanumerics with `_`:

| Variable pattern | Example | Description |
|---|---|---|
| `<PROVIDER>_API_KEY` | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY` | The provider's API key. |
| `<PROVIDER>_API_KEYS` | `OPENAI_API_KEYS=k1,k2,k3` | Comma-separated keys, **round-robined** per call (load spread / rate-limit dodge). |
| `<PROVIDER>_BASE_URL` | `OLLAMA_BASE_URL=http://localhost:11434/v1` | Override the provider host (self-hosted, regional, proxy). |
| `PROVIDER_TIMEOUT_MS` | `60000` | Per-provider request timeout. |
| `CREDENTIAL_SOURCE` | `env` | `env` \| `file`. `file` reads `CREDENTIALS_FILE` and hot-reloads on change (rotation). |
| `CREDENTIALS_FILE` | *(unset)* | Path to a JSON secrets file, e.g. `{ "openai": { "apiKey": "…" } }`. |

**Built-in providers:** `openai`, `anthropic`, `gemini`, `deepseek`, `groq`, `fireworks`, `together`,
`openrouter`, `vllm`, `ollama`, `gmi`, `dashscope`, `siliconflow`, `moonshot`, plus `mock` (no key).
`vllm`/`ollama`/`mock` are local and need no key. A provider that needs a key and has none reports
`unconfigured` on the Health page and raises no alert.

## Default policy (per-org/project override at runtime)

These are the **defaults**; the effective policy can be overridden per org from **Settings → Runtime
policy** (`PUT /api/settings/policy`), applied within the ~30s policy cache.

| Variable | Default | Description |
|---|---|---|
| `RATE_LIMIT_RPM` | `100` | Data-plane requests/min per API key (token bucket, `X-RateLimit-*` headers, 429). |
| `CACHE_ENABLED` | `true` | Enable the exact-match prompt cache. |
| `CACHE_TTL_SECONDS` | `3600` | Cache entry TTL. |
| `CACHE_SCOPE` | `project` | `global` \| `org` \| `project`. Cache-key isolation boundary. |
| `CACHE_SEMANTIC` | `false` | Embedding-similarity cache, consulted on exact miss (opt-in). |
| `CACHE_SEMANTIC_THRESHOLD` | `0.95` | Cosine similarity required for a semantic hit. |

Only **deterministic** requests (temperature `0`/unset) are cached.

## Routing & resilience

| Variable | Default | Description |
|---|---|---|
| `DEFAULT_ROUTING_STRATEGY` | `explicit` | `explicit` \| `cheapest` \| `fastest` \| `fallback` \| `balanced`. Ordering across candidate `(provider, model)` targets. |
| `RETRY_MAX` | `2` | Retries per candidate on retryable errors (timeouts, `429`, `5xx`) before falling back. |
| `DEFAULT_MAX_TOKENS` | `4096` | Completion cap applied when a request omits `max_tokens`, so providers (e.g. OpenRouter) don't reserve the model's full output budget and reject low-credit accounts. Also bounds cost. `0` = pass through (the provider decides). |

## Security — core

| Variable | Default | Description |
|---|---|---|
| `SECURITY_ENABLED` | `true` | Master switch for the request/response security scan. |
| `SECURITY_ON_VIOLATION` | `redact` | `log` \| `redact` \| `block`. A prompt injection can't be safely masked, so `redact` escalates it to a block; `block` blocks every finding; `log` only records (injection included). |
| `SECURITY_SCAN_RESPONSES` | `false` | Also scan provider responses (catch secrets/PII the model echoes) before caching. |
| `SECURITY_STORE_SAMPLE` | `true` | Store a redacted sample of the offending prompt on the security event (secrets/PII masked; injection text kept visible). |

Built-in detection is **in-process regex + checksums** — no sidecar — covering API keys/tokens (~40
formats), PEM private keys, DB/broker connection strings, and structured national/financial IDs across
~20 countries (Aadhaar, PAN, SSN, IBAN, credit-card+Luhn, …), plus context-anchored OTP/PIN/CVV.

### Security — advanced injection detection (2nd pass, opt-in)

Runs only when the fast regex heuristic is clean. Two backends — set a URL for the low-latency HTTP
classifier, else the LLM-as-judge is used.

| Variable | Default | Description |
|---|---|---|
| `SECURITY_INJECTION_LLM` | `false` | **Default** of the runtime toggle (`security.injectionLlm`). |
| `SECURITY_INJECTION_URL` | *(unset)* | HTTP classifier endpoint (Prompt Guard / Lakera / self-hosted sidecar). Presence selects the HTTP backend. |
| `SECURITY_INJECTION_API_KEY` | *(unset)* | Bearer key for the classifier endpoint, if required. |
| `SECURITY_INJECTION_INPUT_KEY` | `input` | Request-body key for the text (`inputs` for HF Inference). |
| `SECURITY_INJECTION_THRESHOLD` | `0.5` | Score at/above which the classifier flags injection. |
| `SECURITY_INJECTION_PROVIDER` | `DEFAULT_PROVIDER` | LLM-judge backend provider (when no URL). |
| `SECURITY_INJECTION_MODEL` | *(provider's first)* | LLM-judge backend model. |

### Security — multilingual PII (NER sidecar, opt-in)

| Variable | Default | Description |
|---|---|---|
| `SECURITY_PII_NER` | `false` | Default of the runtime toggle (`security.piiNer`). |
| `SECURITY_PII_NER_URL` | *(unset)* | NER sidecar (`docker/pii-guard`) endpoint. Presence wires it. |
| `SECURITY_PII_NER_API_KEY` | *(unset)* | Bearer key, if required. |
| `SECURITY_PII_NER_THRESHOLD` | `0.5` | Minimum entity confidence. |

### Security — exhaustive secret scanning (Gitleaks sidecar, opt-in)

| Variable | Default | Description |
|---|---|---|
| `SECURITY_SECRETS` | `false` | Default of the runtime toggle (`security.secretsScanner`). |
| `SECURITY_SECRETS_URL` | *(unset)* | Gitleaks sidecar (`docker/secrets-guard`) endpoint. Presence wires it. |
| `SECURITY_SECRETS_API_KEY` | *(unset)* | Bearer key, if required. |

### Security — cross-layer fusion + adaptive thresholds (opt-in)

| Variable | Default | Description |
|---|---|---|
| `SECURITY_FUSION` | `false` | Fuse regex/NER/secrets/injection confidences into one calibrated risk per region (fewer false pos/neg). Runtime toggle default. |
| `SECURITY_FUSION_REDACT_THRESHOLD` | `0.5` | Fused confidence to redact a region. |
| `SECURITY_FUSION_BLOCK_THRESHOLD` | `0.8` | Fused injection risk to block the request. |
| `SECURITY_FUSION_ADAPTIVE` | `false` | Learn a per-(org,category) redact threshold from operator ✅/❌ labels. Requires `SECURITY_FUSION=true`. |
| `SECURITY_FUSION_ADAPTIVE_ETA` | `0.1` | Learning rate (EMA nudge step). |
| `SECURITY_FUSION_ADAPTIVE_WARMUP` | `5` | Labels before a learned value overrides the default. |

## Observability

| Variable | Default | Description |
|---|---|---|
| `LOG_PROMPTS` | `false` | Capture prompt + response on the request log (Sentry-style). Stores content — enable only where acceptable; reflects any redaction already applied. |
| `LOG_PROMPTS_MAX_CHARS` | `2000` | Per-message/response truncation cap. |

## Alerting, health, billing

| Variable | Default | Description |
|---|---|---|
| `ALERT_WEBHOOK_URL` | *(unset)* | Webhook (e.g. Slack) for triggered alerts. |
| `API_RATE_LIMIT_RPM` | `600` | Per-key rate limit on the control plane (`/api/*`). |
| `TRUST_PROXY` | `false` | Express `trust proxy`: `false`, a hop count (`1` behind one reverse proxy), or proxy IPs/CIDRs (`loopback, 10.0.0.0/8`). Set it when the gateway sits behind nginx/an ingress so the per-IP login throttle sees real client IPs. `true` trusts every hop — only safe if nothing can reach the gateway directly. |
| `HEALTH_PROBE_ENABLED` | `true` | Background provider health monitor. |
| `HEALTH_PROBE_INTERVAL_MS` | `30000` | Health probe interval. |
| `BILLING_LOW_CREDIT_USD` | `5` | Low-credit alert threshold for providers exposing a balance API. |

## Non-LLM AI service balances (Health page, optional)

Shown only when set. Balance/credit monitoring for adjacent AI services.

| Variable | Service |
|---|---|
| `ELEVENLABS_API_KEY` | ElevenLabs (voice — character quota) |
| `APIFY_API_KEY` | Apify (scrape — monthly usage vs cap) |
| `FIRECRAWL_API_KEY` | Firecrawl (scrape — team credit) |
| `SERPAPI_API_KEY` | SerpApi (search — searches left) |
| `PARALLEL_API_KEY` | Parallel (web research — balance) |
| `JINA_API_KEY` | Jina (embeddings/reader — token balance; unofficial endpoint) |
