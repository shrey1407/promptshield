<div align="center">

# 🛡️ PromptShield

### The self-hosted AI Infrastructure Gateway

**Manage, monitor, optimize, and govern all your LLM traffic from one control plane.**

*Kong/NGINX for AI APIs · Datadog for LLM traffic · a cost & governance layer for every model provider.*

[![CI](https://github.com/shrey1407/promptshield/actions/workflows/ci.yml/badge.svg)](https://github.com/shrey1407/promptshield/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6.svg)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

</div>

---

## Why

Companies now call a dozen LLM providers from dozens of apps. That means scattered API keys, no unified
cost view, no central security policy, no caching, no rate limits, no audit trail, and no easy way to
switch or fall back between providers.

**PromptShield** puts one gateway in front of all of it. Every app sends AI requests to PromptShield;
PromptShield inspects, authorizes, caches, meters, secures, and forwards each request to the right
provider — then gives you dashboards, budgets, alerts, and audit logs across the whole organization.

```
┌──────────────────────────────────────────────────────────────┐
│  Web App   Backend   Slack Bot   VSCode Ext   Internal Tools   │
└───────────────────────────────┬──────────────────────────────┘
                                 │  /v1/chat · /v1/chat/completions · /v1/messages
                                 ▼
        ┌───────────────────────────────────────────────┐
        │              PromptShield Gateway              │
        │  auth · rate-limit · budget · security scan ·  │
        │  cache · route · fallback · meter · audit      │
        └───────────────────────────────┬───────────────┘
                                         ▼
   OpenAI · Anthropic · Gemini · DeepSeek · Fireworks · Groq · Together ·
   OpenRouter · Moonshot · SiliconFlow · DashScope · GMI · Ollama · vLLM
```

> **Stop leaking secrets to model providers.** Right now your apps send raw API keys, PII, and
> whatever a user pastes straight to OpenAI/Anthropic. Point them at PromptShield and those are
> **detected and redacted before the request ever leaves your network** — plus prompt-injection
> blocking, a cost dashboard, caching, and budgets. One line of config.

## Integrate in 30 seconds

PromptShield speaks the **OpenAI** and **Anthropic** wire formats — point an existing SDK at it by
changing only `base_url` + `api_key`. These snippets run as-is against a zero-config gateway (the
built-in `mock` provider); use e.g. `openai/gpt-4o-mini` once `OPENAI_API_KEY` is set.

```python
from openai import OpenAI
client = OpenAI(base_url="http://localhost:8080/v1", api_key="psk_dev_local")
resp = client.chat.completions.create(
    model="mock/mock-1",                        # "provider/model"
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

```python
from anthropic import Anthropic
client = Anthropic(base_url="http://localhost:8080", api_key="psk_dev_local")
msg = client.messages.create(
    model="mock/mock-1", max_tokens=256,
    messages=[{"role": "user", "content": "Hello!"}],
)
print(msg.content[0].text)
```

or call the native, provider-agnostic endpoint:

```bash
curl -X POST http://localhost:8080/v1/chat \
  -H "Authorization: Bearer psk_dev_local" -H "Content-Type: application/json" \
  -d '{"provider":"mock","model":"mock-1","messages":[{"role":"user","content":"Hello!"}]}'
```

→ Full **[Integration Manual](docs/INTEGRATION.md)** · **[Quickstart](docs/QUICKSTART.md)**

## Run it

**From source:**

```bash
pnpm install
pnpm dev                                        # gateway on :8080 (in-memory, zero infra)
pnpm --filter @promptshield/dashboard dev       # dashboard on :5173
```

No config needed to start: memory backends, a seeded dev key (`psk_dev_local`), a seeded dashboard
admin (`admin@promptshield.local` / `admin`), and the `mock` provider. Add a real provider by setting
`OPENAI_API_KEY` (or any `<PROVIDER>_API_KEY`) and `DEFAULT_PROVIDER`. Every switch is documented in the
**[Environment Reference](docs/ENVIRONMENT.md)**.

**Docker** — prebuilt images for amd64 and arm64 on GHCR, no build step:

```bash
# Local try-out: dev mode keeps the zero-config defaults above.
docker run -p 8080:8080 -e NODE_ENV=development ghcr.io/shrey1407/gateway:0.1.0

# Anything reachable by others: the image is secure by default (NODE_ENV=production) — it refuses
# the default admin password and doesn't seed the public dev key; create keys from the dashboard.
docker run -p 8080:8080 -e JWT_SECRET="$(openssl rand -hex 32)" \
  -e DASHBOARD_ADMIN_PASSWORD='<a real password>' ghcr.io/shrey1407/gateway:0.1.0

# The dashboard, proxying to that gateway (http://localhost:5173):
docker run -p 5173:80 --add-host=host.docker.internal:host-gateway \
  -e GATEWAY_UPSTREAM=http://host.docker.internal:8080 ghcr.io/shrey1407/dashboard:0.1.0
```

To build the images yourself: `docker build -f docker/Dockerfile.gateway -t promptshield-gateway .`
(and `docker/Dockerfile.dashboard` for the dashboard).

**See the "aha" in 60 seconds** (with the gateway running):

```bash
./scripts/demo.sh    # blocks an injection, redacts a card + API key, shows a cache hit
```

**Production topologies:** [`docker/docker-compose.prod.yml`](docker/docker-compose.prod.yml)
(gateway / worker split over Redis Streams + Mongo) and the Helm chart in
[`deploy/helm/promptshield`](deploy/helm/promptshield). Both require `JWT_SECRET` and
`DASHBOARD_ADMIN_PASSWORD`.

## What you get

| Capability | Summary |
|---|---|
| **Unified gateway** | Native `/v1/chat` **plus** OpenAI (`/v1/chat/completions`) and Anthropic (`/v1/messages`) wire compatibility. |
| **15 providers** | OpenAI, Anthropic, Gemini, DeepSeek, Groq, Fireworks, Together, OpenRouter, Moonshot, SiliconFlow, DashScope, GMI, Ollama, vLLM (+ mock) behind one API. |
| **Auth & tenancy** | Organizations → Projects → API Keys → Users, with RBAC. Apps use `psk_` keys; humans log into the dashboard. |
| **Security** | In-process PII/secret/ID detection (~40 token formats, ~20 countries) + optional injection/NER/Gitleaks sidecars, cross-layer fusion, adaptive thresholds. Redact or block before the prompt ever leaves the gateway. |
| **Cost analytics** | Tokens, latency, cost, cache-hit, ownership per request; cost by day/month/provider/project/user/model + forecast. |
| **Routing & fallback** | Cheapest/fastest/balanced strategies; automatic cross-provider failover with retry. |
| **Prompt caching** | Exact-match + optional semantic cache with TTL and hit analytics. |
| **Budgets & alerts** | Spend caps that warn, alert, or hard-stop; webhook + in-app alerts. |
| **Rate limiting** | Per-principal RPM with `X-RateLimit-*` headers. |
| **Health & billing** | Live provider latency/availability + credit-balance monitoring. |
| **Audit** | Every administrative action recorded and queryable. |
| **Dashboard** | React control plane: Playground, Logs (Sentry-style + AI error explain), Analytics, Security, Budgets, Health, API Keys, Labs. |

## Dashboard

The React dashboard covers **Playground · Logs** (Sentry-style with one-click AI error explain) **·
Analytics · Cost · Security** (see blocked injections + redacted samples) **· Budgets · Health · API
Keys · Labs**. Run `pnpm --filter @promptshield/dashboard dev` (→ `:5173`).

## Highlights for reviewers

- **Reserve-then-settle budgets** — [`budget.service.ts`](apps/gateway/src/services/budget.service.ts):
  the estimated cost is reserved on an atomic counter before the provider call, settled with the
  actual cost after, and refunded on failure, so concurrent requests can't overshoot a hard cap.
- **Noisy-OR signal fusion** — [`security-fusion.ts`](apps/gateway/src/services/security-fusion.ts):
  regex, NER, secret-scanner and classifier confidences are fused per span (`1 − Π(1 − pᵢ)`), so
  several weak signals that agree cross the threshold while a lone weak one doesn't.
- **Linear-time detectors + checksum validators** —
  [`detectors.ts`](apps/gateway/src/infrastructure/security/detectors.ts): ~40 token formats and
  ~20 national/financial ID schemes (Luhn, Verhoeff, mod-97, ISO 7064, …), written to stay linear on
  adversarial input and covered by a 100k-character ReDoS regression suite.
- **Pre-first-token streaming fallback** — [`chat.service.ts`](apps/gateway/src/services/chat.service.ts):
  a stream that fails before its first token moves to the next routing candidate; once a token is
  sent it's committed, so content is never duplicated.
- **Idempotent analytics aggregator** — [`aggregator.ts`](apps/gateway/src/workers/aggregator.ts):
  day/month cost rollups built from at-least-once events, deduplicated by correlation id so
  redelivery never double-counts.

## Known limitations

- No mid-stream failover: after the first token, a provider failure ends the stream.
- Tool/function calling, `response_format`, and image content aren't proxied — the OpenAI/Anthropic
  endpoints carry text chat.
- Pricing comes from a static catalog. Unknown models are flagged `pricingUnknown`, metered at $0, and
  rejected under blocking budgets.
- Redis Streams and the Helm chart are verified by tests and config rendering, not on a production
  cluster.
- The ML sidecars (injection classifier, multilingual NER, Gitleaks) are opt-in, separately built
  images; without them, detection is the in-process regex/checksum layer.

## Documentation

- **[Quickstart](docs/QUICKSTART.md)** — install, run, first request.
- **[Integration Manual](docs/INTEGRATION.md)** — auth, the three wire formats, streaming, routing,
  caching, security behavior, rate limits, errors, endpoint reference.
- **[Integrations](docs/INTEGRATIONS.md)** — copy-paste for LangChain, LlamaIndex, Vercel AI SDK,
  LiteLLM, Continue/Cursor, n8n.
- **[Environment Reference](docs/ENVIRONMENT.md)** — every environment variable, default, and meaning.
- **[Architecture Overview](docs/ARCHITECTURE.md)** — monorepo, layers, request lifecycle, subsystems,
  data model, deployment topologies.
- **[How it compares](docs/COMPARISON.md)** — vs LiteLLM, Portkey, Helicone, Cloudflare AI Gateway.
- **[Full docs index](docs/README.md)** — the guides above plus the original design documents.

## Tech stack

**Backend** Node.js · Express · TypeScript
**Frontend** React · TypeScript · TailwindCSS · TanStack Query · Recharts
**Data** MongoDB · Redis (both optional — in-memory by default)
**Ops** Docker · docker-compose · Helm/Kubernetes

## Contributing

PromptShield is built to be extended. Adding a provider, middleware, cache backend, detector, or alert
channel should never require touching the core. See [`CONTRIBUTING.md`](CONTRIBUTING.md) and the
[plugin system](docs/12-plugin-system.md).

## License

[Apache-2.0](LICENSE).
