# Changelog

All notable changes to PromptShield are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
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

### Changed
- Request security scanning moved into the `ChatService` choke point, so template-rendered and
  workflow prompts are scanned (closed a bypass).

### Notes
- The `@promptshield/sdk` package is now publishable (`publishConfig.access: public`). A compiled
  `dist` build (so non-bundler consumers can `require`/`import` without TS) is a planned follow-up.

## [0.1.0] — initial

First self-hosted build of the gateway: native `POST /v1/chat`, 15 providers behind one API,
auth/tenancy (Organizations → Projects → API Keys → Users) with RBAC, usage + cost analytics
(micro-units, day/month rollups), exact + semantic prompt caching, rate limiting, budgets, alerts,
audit, provider health + balance monitoring, the security detection pipeline (PII/secrets/IDs +
injection), routing strategies with fallback, prompt templates + A/B, workflows, eval scorecards, and
the React dashboard. Runs on in-memory backends with zero infrastructure; Mongo/Redis switchable by
env. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how it all fits together.
