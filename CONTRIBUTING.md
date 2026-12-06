# Contributing to PromptShield

Thanks for helping. PromptShield is a TypeScript pnpm monorepo; most contributions — a provider, a
detector, a routing strategy — are additive and don't touch the core. Start with
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the pieces fit.

## Setup

Prerequisites: **Node 22+** (CI tests 22, 24 and 26; `.nvmrc` pins 24), **pnpm 9** (`corepack enable`
picks the exact version from `package.json`), and optionally **Docker** (MongoDB/Redis and the
security sidecars).

```bash
git clone https://github.com/shrey1407/promptshield.git
cd promptshield
pnpm install
pnpm dev                                    # gateway on :8080 — in-memory, zero infra
pnpm --filter @promptshield/dashboard dev   # dashboard on :5173 (second terminal)
./scripts/demo.sh                           # smoke test: injection blocked, PII redacted, cache hit
```

No `.env` is needed: memory backends, the `mock` provider, a dev key `psk_dev_local`, and a dashboard
login `admin@promptshield.local` / `admin`. Copy `.env.example` to `.env` to change settings (every
variable is in [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md)). For Mongo + Redis:
`docker compose -f docker/docker-compose.yml up -d`, then `STORAGE=mongo CACHE=redis pnpm seed`.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Gateway with hot reload (`tsx watch`). |
| `pnpm start` | Gateway, no watch. |
| `pnpm worker` | Workers only (`ROLE=worker`, no HTTP; needs `EVENT_BUS=redis`). |
| `pnpm seed` | Seed the dev org/project/user/key into the configured store. |
| `pnpm typecheck` | `tsc --noEmit` over `packages/*`, `apps/gateway`, and `scripts`. |
| `pnpm test` / `pnpm test:watch` | Vitest, once / in watch mode. |
| `pnpm lint` | ESLint (TypeScript rules everywhere, React hooks/refresh rules in the dashboard). |
| `pnpm format` / `pnpm format:check` | Prettier over code and JSON (Markdown is hand-formatted) — write / check. |
| `pnpm --filter @promptshield/dashboard <dev\|build\|preview\|typecheck>` | Dashboard dev server, production build (type-checks first), preview, type-check. |

## Repository layout

```
apps/gateway/src/
  config.ts           zod schema for every env var (fails fast at boot)
  container.ts        DI wiring — the only place that chooses concrete implementations
  main.ts             entrypoint: roles, boot-time seeding, graceful shutdown
  http/               app.ts (routes + role gates), controllers/, middleware/, dto.ts
  services/           use cases: chat, security, budget, routing, analytics, …
  infrastructure/     memory / Mongo / Redis adapters, auth strategies, detectors, sidecar clients
  workers/            event consumers: usage recorder, aggregator, alerts, audit, monitor
apps/dashboard/src/   pages/, components/, lib/ (API client, types)
packages/core/        entities, ports, events, errors, policy — no I/O
packages/providers/   base/ (BaseAdapter, OpenAICompatibleAdapter), anthropic/, gemini/, mock/,
                      catalog.ts, registry.ts
packages/shared/      constants shared by gateway, SDK and dashboard
packages/sdk/         typed client
docker/  deploy/helm/ Dockerfiles, compose files, nginx template, sidecars; Helm chart
docs/                 developer guides + the original design documents
examples/  scripts/   example clients; demo.sh, seed.ts
```

Dependencies point inward: everything may import `packages/core`; `core` imports nothing, and no
package imports from `apps/*`. Services depend on ports, never on infrastructure classes —
`container.ts` does the wiring.

## Adding a provider

**OpenAI-compatible API** (most providers): add one entry to `OPENAI_COMPATIBLE_PROVIDERS` in
[`packages/providers/src/catalog.ts`](packages/providers/src/catalog.ts). `registerBuiltInProviders`
registers every entry; no other code changes.

```ts
{
  name: 'acme',
  defaultBaseUrl: 'https://api.acme.ai/v1',
  capabilities: { chat: true, stream: true, embeddings: false },
  models: [{ id: 'acme-large', contextWindow: 128_000, pricing: usd(500, 1_500) }], // micro-USD per 1K tokens
  // authScheme: 'none',        // local servers that take no auth header (vLLM, Ollama)
  // billing: { url, extract }, // optional balance endpoint, shown on the Health page
},
```

Credentials follow the naming convention — `ACME_API_KEY`, optional `ACME_BASE_URL`, and
`ACME_API_KEYS=k1,k2` for rotation. List and price the models you support: unlisted models still work
but are flagged `pricingUnknown` and fail closed under a blocking budget.

**Any other API:** create `packages/providers/src/<name>/<name>.adapter.ts` extending `BaseAdapter`
and implement `invoke()` (normalized request → vendor format → `NormalizedChatResponse`); add
`stream()`, `embeddings()`, `healthCheck()` or `getBilling()` as the vendor supports them. `BaseAdapter`
supplies the circuit breaker, error mapping, token estimates and cost. Register it in
`registerBuiltInProviders` ([`packages/providers/src/index.ts`](packages/providers/src/index.ts));
[`anthropic/`](packages/providers/src/anthropic) and [`gemini/`](packages/providers/src/gemini) are
worked examples.

Either way, add a test with a stubbed `fetch` (`vi.stubGlobal('fetch', …)`) covering the request
mapping, the response/stream parsing, and an error status, and add the name to the provider lists in
`README.md`, `docs/INTEGRATION.md`, `docs/ENVIRONMENT.md` and `.env.example`.

## Adding a security detector

Detectors implement the `Detector` port (`category` + `detect(text) → Detection[]` spans) and are
registered in `registerBuiltInDetectors`
([`apps/gateway/src/infrastructure/security/detectors.ts`](apps/gateway/src/infrastructure/security/detectors.ts)).
Most are one `RegexDetector` line with an optional validator:

```ts
registry.register(new RegexDetector('national_id', /\b\d{3}-\d{4}-\d{4}\b/, 'high', myChecksumValid));
```

- **Severity drives the action:** `high`/`medium` spans are redacted; `low` ones are only recorded, so
  use `low` for patterns that collide with ordinary numbers (or add a checksum validator).
- **New category?** Add it to `SecurityCategory` in `packages/core/src/events.ts`.
- **Keep it linear-time.** Every prompt runs through every detector, so a backtracking-prone regex is
  a denial of service. Anchor the start of a run with a lookbehind, bound repetition
  (`{1,64}`, not `+`), and avoid nested quantifiers over overlapping classes.
- **Test it** in `detectors.test.ts`: true positives, near misses, checksum failures, and the
  100k-character linear-time suite (`linear-time detectors (ReDoS regression)`).

## Tests

- Vitest, colocated as `*.test.ts` next to the code (`apps/gateway/src/**`, `packages/**`). The root
  `vitest.config.ts` aliases the `@promptshield/*` packages to source, so no build step is needed.
- Unit-test services against the in-memory implementations (`InMemory*` repositories, cache, spend
  store, event bus) rather than mocks of them; a small capturing `EventBus` is enough to assert events.
- Never call a real LLM provider: use the `mock` provider or a stubbed `fetch`.
- New behavior ships with tests; a bug fix ships with a regression test.

## What CI checks

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on pushes and PRs to `main`, on Node 22,
24 and 26:

1. `pnpm install --frozen-lockfile` (commit `pnpm-lock.yaml` when dependencies change),
2. `pnpm lint` and `pnpm format:check` (once, on Node 24),
3. `pnpm typecheck`,
4. `pnpm test`,
5. `pnpm --filter @promptshield/dashboard build` (type-check + production build).

Tagging `v*` also runs
[`docker-publish.yml`](.github/workflows/docker-publish.yml), which publishes the gateway and dashboard
images to GHCR.

## Style

- TypeScript strict; no `any` on public surfaces. Types `PascalCase`, values `camelCase`, files
  `kebab-case`.
- Money is integer **micro-units** end to end; convert only for display.
- Side effects (usage, alerts, audit) go through the event bus, not the request path.
- No secrets in code, tests, fixtures or logs.
- Formatting is Prettier's job (`.prettierrc`): run `pnpm format` before committing — CI fails on
  unformatted code. Lint with `pnpm lint`; fix findings rather than disabling rules, and when a
  disable is genuinely needed, add a `-- reason`.

## Changing a port (`packages/core`)

Ports are contracts that every adapter implements. Prefer additive changes (optional methods or
fields); if a change is breaking, update every built-in implementation in the same PR and call it out
in the PR description.

## Commits and pull requests

- [Conventional Commits](https://www.conventionalcommits.org/): `feat(providers): add acme`,
  `fix(cache): include routing in the key`, `docs: …`.
- One logical change per PR; fill in the [PR template](.github/PULL_REQUEST_TEMPLATE.md) and link the
  issue. Update the docs when behavior or env vars change, and add a line to
  [`CHANGELOG.md`](CHANGELOG.md) for user-facing changes.
- Keep diffs focused — no unrelated reformatting.

## Security

Don't open public issues for vulnerabilities — follow [`SECURITY.md`](SECURITY.md). Treat changes to
auth, credentials, or the security pipeline as sensitive and explain the threat model in the PR.

## Community

Be excellent to each other — see [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Use GitHub Discussions for
questions and design ideas, and Issues for bugs and feature requests.
