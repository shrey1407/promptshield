# 14. Suggested GitHub Repository Structure

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

This is the top-level, GitHub-facing layout — the monorepo plus the community/CI/ops files an
enterprise OSS project needs. For the *internal* code layout see
[folder structure](02-folder-structure.md).

## 14.1 Repository tree

```
promptshield/
├── apps/
│   ├── gateway/                # Express backend (data + control plane)
│   │   ├── src/                # see docs/02
│   │   ├── test/
│   │   ├── Dockerfile
│   │   └── package.json
│   └── dashboard/              # React SPA
│       ├── src/
│       ├── Dockerfile
│       └── package.json
│
├── packages/
│   ├── core/                   # domain entities + ports (zero deps)
│   ├── providers/              # provider adapters
│   ├── shared/                 # shared types, DTOs, utils
│   └── sdk/                    # published client SDK
│
├── plugins/                    # first-party optional plugins (examples + extras)
│   ├── alert-pagerduty/
│   └── cache-semantic/
│
├── docs/                       # architecture docs (this set) + guides
│   ├── README.md
│   ├── 01-high-level-architecture.md ... 14-repo-structure.md
│   ├── adr/                    # Architecture Decision Records
│   │   └── 0001-clean-architecture.md
│   ├── guides/                 # how-to: add-a-provider, deploy, configure
│   └── openapi/                # openapi.yaml for /v1 and /api
│
├── deploy/
│   ├── helm/promptshield/      # Helm chart (enterprise)
│   └── k8s/                    # raw manifests / kustomize
│
├── docker/
│   ├── docker-compose.yml      # dev: gateway + mongo + redis + dashboard
│   └── docker-compose.prod.yml
│
├── scripts/
│   ├── seed.ts                 # seed org/project/key for local dev
│   ├── migrate.ts              # Mongo migrations runner
│   └── dev.sh
│
├── examples/                   # runnable client examples (node, python, curl, slack-bot)
│
├── .github/
│   ├── workflows/              # ci.yml, release.yml, codeql.yml, docker-publish.yml
│   ├── ISSUE_TEMPLATE/         # bug.yml, feature.yml, new-provider.yml
│   ├── PULL_REQUEST_TEMPLATE.md
│   ├── CODEOWNERS
│   └── dependabot.yml
│
├── .changeset/                 # versioning for packages (changesets)
├── README.md
├── CONTRIBUTING.md
├── CODE_OF_CONDUCT.md
├── SECURITY.md                 # vuln disclosure policy
├── GOVERNANCE.md               # maintainers, decision process
├── ROADMAP.md                  # links to docs/13-roadmap.md
├── CHANGELOG.md
├── LICENSE                     # Apache-2.0 (intended)
├── .env.example
├── package.json                # workspace root
├── pnpm-workspace.yaml
├── turbo.json                  # or nx — task pipeline/caching
├── tsconfig.base.json
├── .eslintrc.cjs  .prettierrc  .editorconfig
└── .gitignore
```

## 14.2 Why a monorepo

- **Atomic changes across boundaries** — a port change in `packages/core` and its adapter in
  `packages/providers` land in one PR/commit, so contracts never drift.
- **Shared tooling** — one ESLint/TS/test config; one CI; `turbo`/`nx` caches builds so only
  affected packages rebuild.
- **Independent publishing** — `packages/sdk` and `packages/core` publish to npm via
  changesets while apps deploy as containers.
- **Clear ownership** — `CODEOWNERS` maps `packages/providers/openai/**` etc. to reviewers.

## 14.3 CI/CD (`.github/workflows`)

| Workflow | Trigger | Does |
|----------|---------|------|
| `ci.yml` | PR / push | install, typecheck, lint, unit + adapter-conformance tests, build (turbo-affected only) |
| `codeql.yml` | schedule / PR | static security analysis |
| `docker-publish.yml` | tag | build + push gateway/dashboard images |
| `release.yml` | tag | changesets version + npm publish for packages |
| `docs.yml` | push to docs | validate mermaid + links, publish docs site |

Adapter PRs must pass the provider conformance suite; security-sensitive paths require a
CODEOWNERS review.

## 14.4 Key root files

- **CONTRIBUTING.md** — setup + how to add each extension type ([doc 15](../CONTRIBUTING.md)).
- **SECURITY.md** — private disclosure channel; PromptShield handles prompts + credentials, so
  this is first-class.
- **GOVERNANCE.md** — maintainer roles, how decisions/ADRs are made, how a plugin becomes
  "official."
- **docs/adr/** — Architecture Decision Records; each significant choice (clean architecture,
  Mongo+Redis split, event bus) gets one, so the *why* survives.
- **.env.example** — every config key documented for self-hosting.

## 14.5 Labels & templates that grow the ecosystem

- Issue templates: `bug`, `feature`, and a dedicated **`new-provider`** template (checklist
  from [doc 7](07-provider-adapters.md)).
- Labels: `good-first-issue`, `provider`, `middleware`, `security`, `dashboard`, `docs`,
  `phase-0..6`.
- A "provider matrix" in the README (supported vendors × capabilities) that contributors
  extend — visible progress that pulls in more contributors.
