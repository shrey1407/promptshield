# Changelog

All notable changes to PromptShield are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] — 2026-12-06

First public release of the gateway: native `POST /v1/chat`, 15 providers behind one API,
auth/tenancy (Organizations → Projects → API Keys → Users) with RBAC, usage + cost analytics
(micro-units, day/month rollups), exact + semantic prompt caching, rate limiting, budgets, alerts,
audit, provider health + balance monitoring, the security detection pipeline (PII/secrets/IDs +
injection), routing strategies with fallback, prompt templates + A/B, workflows, eval scorecards, and
the React dashboard. Runs on in-memory backends with zero infrastructure; Mongo/Redis switchable by
env. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how it all fits together.

### Added
- **Tooling:** ESLint (typescript-eslint + React hooks/refresh) and Prettier checks in CI; the
  codebase is formatted and lint-clean.
- CI runs on **Node 22, 24 and 26**; Docker images publish for **amd64 + arm64**.
- **OpenAI-wire-compatible endpoint** `POST /v1/chat/completions` — existing OpenAI SDKs work by
  swapping `base_url` + key (non-streaming + SSE streaming).
- **Anthropic-wire-compatible endpoint** `POST /v1/messages` — Anthropic SDKs work the same way
  (named streaming events).
- **Streaming routing fallback** — a stream that fails before the first token transparently fails over
  to the next routing candidate.
- **Cross-layer security fusion** + an **adaptive-threshold feedback loop** (`SECURITY_FUSION`,
  `SECURITY_FUSION_ADAPTIVE`).
- Developer docs: [Integration Manual](docs/INTEGRATION.md), [Environment Reference](docs/ENVIRONMENT.md),
  [Architecture Overview](docs/ARCHITECTURE.md), [Integrations](docs/INTEGRATIONS.md),
  [Comparison](docs/COMPARISON.md).
- Repository: `LICENSE` (Apache-2.0), CI (GitHub Actions), `SECURITY.md`, `CODE_OF_CONDUCT.md`,
  issue/PR templates, this changelog.
- `x-api-key` accepted as an alternative to `Authorization: Bearer` (the header Anthropic SDKs send).
- Provider health status `unconfigured` for providers with no credential (no alert); global
  provider-health and low-credit alerts now appear on the Alerts page.
- The dashboard image is published to GHCR alongside the gateway (`docker-publish.yml`).

### Changed
- **Node 22+ required** (Node 20 reached end-of-life); the images run on Node 24. GitHub Actions
  updated to current majors.
- Docker images run as **non-root**; the gateway image no longer needs a package manager at runtime.
  secrets-guard uses Gitleaks 8.30 and picks the right binary per architecture.
- **Model catalog refreshed** against each provider's live model list: Claude 5.5, Gemini 3.8/4,
  DeepSeek `deepseek-flash`/`deepseek-v4-pro`, Kimi K3 and `gpt-5-mini`; retired models removed.
- Request security scanning moved into the `ChatService` choke point, so template-rendered and
  workflow prompts are scanned (closed a bypass).
- Streaming: a client disconnect cancels the upstream call and meters the partial usage; errors before
  the first token return a normal HTTP status; the provider's real finish reason (e.g. `length`) is
  passed through.
- Models without catalog pricing are flagged `pricingUnknown` and fail closed under a blocking budget;
  embeddings are budget-metered.
- A provider's circuit breaker counts only server-side failures (5xx, timeouts, network), never 4xx.
- The dashboard's nginx upstream is configurable (`GATEWAY_UPSTREAM`); the Helm chart sets it to
  `<release>-gateway`, fixing a dashboard crash-loop. Helm images point at GHCR, the security sidecars
  are opt-in, and MongoDB/Redis are documented as bring-your-own.
- The dev compose file starts only MongoDB + Redis by default; the security sidecars are behind the
  `sidecars` profile.

### Security
- `NODE_ENV=production` (the Docker image default) refuses a default/weak admin password and doesn't
  seed the public `psk_dev_local` key. An unset `JWT_SECRET` means an ephemeral random secret; weak or
  placeholder values are rejected at boot.
- `POST /api/auth/login` is throttled per IP and per account (`429` + `Retry-After`).
- Provider allowlists apply to every routing candidate and workflow step, not just the primary
  provider.
- Email and JWT detectors rewritten to run in linear time (a long crafted prompt could block the
  event loop).

### Fixed
- Production compose: the gateway no longer declares two replicas on one host port, and the worker
  no longer inherits the HTTP healthcheck (it serves no HTTP).
- `pii-guard` extracts `person` entities by default.
- Docs: prompt injection is blocked under `redact` and `block` but only recorded under `log`; the
  Integration Manual now has a full endpoint reference with roles and status codes.

### Notes
- The `@promptshield/sdk` package is now publishable (`publishConfig.access: public`). A compiled
  `dist` build (so non-bundler consumers can `require`/`import` without TS) is a planned follow-up.

[Unreleased]: https://github.com/shrey1407/promptshield/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/shrey1407/promptshield/releases/tag/v0.1.0
