# How PromptShield compares

There are several good AI gateways / LLMOps tools. This is an honest look at where PromptShield fits.
If another tool is a better match for you, use it — we'd rather you ship.

> Comparisons reflect our understanding at the time of writing and change fast. Corrections via PR are
> welcome. Verify against each project's current docs before deciding.

## The short version

- **PromptShield** is a **self-hosted, security-first, all-in-one** gateway. Its distinctive bet is
  **inline data protection** — PII and secrets are detected and **redacted before the prompt ever
  reaches the provider**, plus prompt-injection blocking — combined with cost/governance and a
  dashboard, in one deployable, with **no data leaving your infrastructure** and no per-token fee.
- Pick something else if you need the **broadest provider list** (LiteLLM), a **polished hosted
  service** you don't run yourself (Portkey, Helicone), or a **zero-ops edge** cache/analytics layer
  (Cloudflare AI Gateway).

## Feature matrix

| | **PromptShield** | LiteLLM | Portkey | Helicone | Cloudflare AI Gateway |
|---|---|---|---|---|---|
| Self-hostable (OSS) | ✅ | ✅ | ✅ (core) | ✅ | ❌ (managed edge) |
| Runs with zero infra | ✅ (in-memory default) | ~ (needs config/DB for full) | ~ | ~ | ✅ (hosted) |
| OpenAI-wire compatible | ~ (text chat; no tools/vision yet) | ✅ | ✅ | ✅ (proxy) | ✅ |
| Anthropic-wire compatible | ~ (text messages; no tools/vision yet) | ~ (via translation) | ~ | ~ | ~ |
| # providers | 15 | 100+ | many | many | several |
| Inline **PII/secret redaction** before forward | ✅ (regex+checksums, ~20 countries; optional NER/Gitleaks sidecars) | ~ (guardrail hooks) | ✅ (guardrails) | ~ | ❌ |
| **Prompt-injection** blocking | ✅ (heuristic + optional model classifier + fusion) | ~ | ✅ | ~ | ❌ |
| Adaptive/learned detection thresholds | ✅ | ❌ | ❌ | ❌ | ❌ |
| Cost analytics + budgets/caps | ✅ | ✅ | ✅ | ✅ (analytics) | ~ (analytics) |
| Prompt caching (exact + semantic) | ✅ | ✅ | ✅ | ~ | ✅ (exact) |
| Routing + cross-provider fallback | ✅ | ✅ | ✅ | ~ | ~ |
| Built-in dashboard | ✅ | ~ (admin UI) | ✅ (hosted) | ✅ (hosted) | ✅ (hosted) |
| RBAC + audit + tenancy | ✅ | ~ | ✅ | ~ | ~ |
| Data stays on your infra | ✅ | ✅ | ~ (hosted default) | ~ (hosted default) | ❌ (edge) |
| Maturity / ecosystem | 🌱 new | 🌳 large | 🌳 large | 🌳 large | 🌳 (Cloudflare) |

✅ = first-class · ~ = partial / via extension / plan-dependent · ❌ = not a focus. Ecosystem/maturity
is where PromptShield is honestly youngest.

## When PromptShield is the right pick

- You must **not leak secrets/PII** to model providers, and want that enforced at the gateway rather
  than trusting every app — redaction happens **before** the request leaves your network.
- You want cost control, caching, routing, security, and a dashboard **in one self-hosted box** without
  wiring five tools together.
- You want **drop-in** adoption (change `base_url`) for both OpenAI- and Anthropic-style text chat
  (tool calling and images aren't proxied yet).
- You don't want a per-token SaaS bill or your prompts flowing through a third party.

## When to choose another tool

- **LiteLLM** — you need the longest provider list and a mature, widely-deployed proxy.
- **Portkey** — you want a hosted gateway with guardrails and don't want to run infrastructure.
- **Helicone** — observability/logging is your primary need and hosted is fine.
- **Cloudflare AI Gateway** — you want a zero-ops edge cache + analytics layer and use Cloudflare.

## Interop, not lock-in

PromptShield speaks the OpenAI wire format, so you can put it **in front of** LiteLLM or a provider and
remove it later with a one-line change. Adopt it for the security + governance layer; keep whatever
else you like underneath.
