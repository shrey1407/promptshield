# PromptShield — Documentation

Documentation for PromptShield, a self-hosted AI Infrastructure Gateway. Read
[`ARCHITECTURE.md`](ARCHITECTURE.md) for the shipped architecture and canonical vocabulary.

> **Status: built.** All roadmap phases (0–6) are implemented and running — the design docs below
> now describe a working system. Start with the developer guides.

## Start here (developer guides)

| Guide | What it covers |
|---|---|
| [Quickstart](QUICKSTART.md) | Install, run, first request in minutes. |
| [Integration Manual](INTEGRATION.md) | Point your apps at the gateway: auth, the three wire formats (native/OpenAI/Anthropic), streaming, routing, caching, security behavior, rate limits, errors. |
| [Environment Reference](ENVIRONMENT.md) | Every environment variable, default, and meaning. |
| [Architecture Overview](ARCHITECTURE.md) | Monorepo, layers, request lifecycle, subsystems, data model, deployment topologies. |

## The 15 design deliverables

| #  | Document | What it covers |
|----|----------|----------------|
| 1  | [High-level architecture](01-high-level-architecture.md) | System context, layers, control-plane vs data-plane, C4-style views. |
| 2  | [Folder structure](02-folder-structure.md) | Internal layout of the gateway app under clean architecture. |
| 3  | [Core modules](03-core-modules.md) | Every module, its responsibility, and its public ports. |
| 4  | [Request lifecycle](04-request-lifecycle.md) | Step-by-step path of a request through the gateway. |
| 5  | [Database design](05-database-design.md) | MongoDB collections, Redis keyspaces, indexes, retention. |
| 6  | [API design](06-api-design.md) | Data-plane (`/v1/*`) and control-plane (`/api/*`) contracts. |
| 7  | [Provider adapter architecture](07-provider-adapters.md) | The `ProviderAdapter` port, registry, and how to add a provider. |
| 8  | [Middleware pipeline](08-middleware-pipeline.md) | The ordered chain that processes every request. |
| 9  | [Event flow](09-event-flow.md) | The event bus, event catalog, and consumers. |
| 10 | [Sequence diagrams](10-sequence-diagrams.md) | Mermaid sequences for the key flows. |
| 11 | [Design patterns](11-design-patterns.md) | Patterns used and where, with rationale. |
| 12 | [Plugin / extension system](12-plugin-system.md) | How every extension point is registered and loaded. |
| 13 | [Roadmap: MVP → Enterprise](13-roadmap.md) | Phased delivery plan and milestones. |
| 14 | [Repository structure](14-repo-structure.md) | Top-level monorepo layout and community files. |
| 15 | [Contribution guidelines](../CONTRIBUTING.md) | How to contribute (lives at repo root by convention). |

## Build & operations (production-grade delivery)

Deeper build/ops docs that turn the architecture into a shippable, production-grade system.
The roadmap ([13](13-roadmap.md)) is the *what/when*; these are the *how*, the *corner cases*,
and the *operability*.

| Doc | Document | What it covers |
|-----|----------|----------------|
| 15 | [Development plan](15-development-plan.md) | End-to-end phased build order: epics, work items, dependencies, exit gates, DoD. |
| 16 | [Edge cases & hardening](16-edge-cases.md) | Exhaustive corner-case catalog by subsystem, each with required handling. |
| 17 | [Production readiness](17-production-readiness.md) | SLOs, observability, scaling, resilience, security, DR, runbooks, go-live checklist. |

> Cross-references: the development plan tags each phase's corner cases as `[EC-§...]`
> (into doc 16) and its non-functional gates as `[PR-§...]` (into doc 17).

## Reading order

- **New to the project?** 1 → 4 → 7 → 5 → 6.
- **Building the MVP?** 13 (scope) → 15 (build plan, Phase F+0) → 2 (layout) → 3 (modules) →
  8 (pipeline) → 7 (adapters).
- **Delivering to production?** 15 (development plan) → 16 (edge cases) → 17 (production
  readiness / go-live checklist).
- **Adding an extension?** 12 (plugin system) → the relevant port doc (7 for providers,
  8 for middleware, 9 for alert channels).

## Conventions used in these docs

- Diagrams are [mermaid](https://mermaid.js.org/) fenced blocks; GitHub renders them inline.
- `Port` = an interface defined in the domain/application layer. `Adapter` = a concrete
  implementation in infrastructure. Dependencies always point inward (toward `core`).
- Code identifiers use `PascalCase` for types/interfaces, `camelCase` for values, and
  `kebab-case` for file and folder names.
