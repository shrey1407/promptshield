# Contributing to PromptShield

Thanks for helping build the open-source AI Infrastructure Gateway. PromptShield is designed
so that **most contributions are additive plugins** — a new provider, middleware, detector,
cache backend, or alert channel — that never touch the core. This guide gets you from clone
to merged PR.

> New here? Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the shipped design, then
> [`docs/README.md`](docs/README.md) for the architecture. The single most useful doc for
> contributors is the [plugin system](docs/12-plugin-system.md).

## 1. Ways to contribute

| You want to… | Start here |
|--------------|-----------|
| Add an LLM provider | [Provider adapters](docs/07-provider-adapters.md) §7.6 checklist |
| Add a pipeline middleware | [Middleware pipeline](docs/08-middleware-pipeline.md) §8.5 |
| Add a security detector | [Core modules](docs/03-core-modules.md) → Security + [plugins](docs/12-plugin-system.md) |
| Add an alert channel | [Plugin system](docs/12-plugin-system.md) §12.5 |
| Add a cache/storage backend | [Plugin system](docs/12-plugin-system.md) §12.1 |
| Build a dashboard panel | [Plugin system](docs/12-plugin-system.md) §12.6 |
| Fix a bug / improve docs | grab a `good-first-issue` |

## 2. Development setup

Prerequisites: **Node 20+**, **pnpm 9+**, **Docker** (for Mongo + Redis).

```bash
git clone https://github.com/shrey1407/promptshield.git
cd promptshield
pnpm install
cp .env.example .env
docker compose -f docker/docker-compose.yml up -d   # Mongo + Redis
pnpm seed                                            # create a dev org/project/key
pnpm dev                                             # gateway + dashboard
```

Send a test request:

```bash
curl -X POST http://localhost:8080/v1/chat \
  -H "Authorization: Bearer $PROMPTSHIELD_DEV_KEY" \
  -H "Content-Type: application/json" \
  -d '{"provider":"openai","model":"gpt-4o","messages":[{"role":"user","content":"hi"}]}'
```

## 3. Project layout (where things go)

- `apps/gateway` — backend. Business logic in `services/`, HTTP in `http/`, infra in
  `infrastructure/`. Keep controllers thin.
- `apps/dashboard` — React UI. Talks only to `/api/*`.
- `packages/core` — domain entities + **ports**. Zero runtime deps. Changing a port is a big
  deal (see §7).
- `packages/providers` — provider adapters.
- `packages/shared` / `packages/sdk` — shared types and the client SDK.

Respect the dependency direction: `core` ← everything; nothing depends on `apps/*`. See
[folder structure](docs/02-folder-structure.md).

## 4. Adding a provider (most common PR)

1. `packages/providers/src/<name>/` — `<name>.adapter.ts` extending `BaseAdapter` (or
   `BaseHttpProvider` for OpenAI-compatible APIs), `pricing.ts`, `mappers.ts`.
2. Implement `chat` (+ `stream`/`embeddings` if supported), `countTokens`, `estimateCost`,
   `listModels`, `healthCheck`; add `getBilling` only if the vendor exposes billing.
3. Register in `packages/providers/src/index.ts`.
4. Add fixtures under `__fixtures__/` and make the **provider conformance suite** pass:
   ```bash
   pnpm test:adapters --provider <name>
   ```
5. Update the provider matrix in the README and add an adapter README with supported models.

No changes to `core`, `services`, or the dashboard should be needed. Use the **`new-provider`**
issue template.

## 5. Coding standards

- **TypeScript strict.** No `any` on public surfaces. Types/interfaces `PascalCase`, values
  `camelCase`, files/folders `kebab-case`.
- **Depend on ports, not implementations.** Never `new` infrastructure inside a service —
  inject it. Never import a concrete provider outside the registry.
- **Never block the hot path.** Side-effects go through the [event bus](docs/09-event-flow.md).
- **No secrets in code or logs.** API keys are hashed; provider credentials are secret-manager
  refs. Loggers redact.
- **Lint/format:** `pnpm lint && pnpm format`. Config is shared at the root; don't override
  per-package without discussion.

## 6. Testing

| Level | Command | Expectation |
|-------|---------|-------------|
| Unit | `pnpm test` | services tested against in-memory port fakes |
| Adapter conformance | `pnpm test:adapters` | every provider passes the shared suite |
| Integration | `pnpm test:int` | pipeline over ephemeral Mongo/Redis (testcontainers) |
| Type + lint | `pnpm typecheck && pnpm lint` | clean |

New behavior ships with tests. Bug fixes ship with a regression test. Adapters must pass the
conformance suite before review.

## 7. Changing a port (`packages/core`)

Ports are contracts many plugins depend on. If you must change one:
1. Open an issue/ADR first (`docs/adr/`) describing the change and migration.
2. Prefer **additive** changes (optional methods/fields).
3. A breaking change bumps the package **major** and updates every built-in implementation +
   the conformance suites in the same PR.

## 8. Commits & PRs

- **Conventional Commits:** `feat(providers): add mistral adapter`,
  `fix(cache): correct TTL rounding`, `docs: ...`, `chore: ...`.
- Add a **changeset** for user-facing changes to published packages: `pnpm changeset`.
- One logical change per PR. Fill in the PR template (what/why/testing). Link the issue.
- Keep diffs focused — don't reformat unrelated files.
- CI must be green: typecheck, lint, unit, adapter conformance, build.

## 9. Reviews & ownership

- `CODEOWNERS` routes reviews (e.g. provider dirs, security paths). Security-sensitive changes
  (auth, detectors, credential handling) require a maintainer review.
- Be responsive to review; maintainers aim to triage within a few days.

## 10. Security

Do **not** open public issues for vulnerabilities. Follow [`SECURITY.md`](SECURITY.md) for
private disclosure. PromptShield handles prompts and provider credentials — treat anything
touching auth, secrets, or the security pipeline as sensitive.

## 11. Community

- Be excellent to each other — see [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
- Discussion: GitHub Discussions for design, Issues for bugs/features.
- Larger changes: propose an **ADR** in `docs/adr/` before big PRs so the design is agreed
  before the code.

Welcome aboard — every new provider, detector, and channel makes PromptShield more useful for
everyone. 🛡️
