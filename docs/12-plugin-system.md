# 12. Extension / Plugin System

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.
>
> For extension recipes that match the shipped code (providers, detectors), see
> [CONTRIBUTING.md](../CONTRIBUTING.md#adding-a-provider).

PromptShield's premise is that the **common needs are built in and everything else is a
plugin**. A plugin is a module that implements a known port and registers itself. No core
edits, no forks. This document is the contract for every extension point.

## 12.1 Extension points

| Extension | Port | Registry | Typical additions |
|-----------|------|----------|-------------------|
| **Provider** | `ProviderAdapter` | `ProviderRegistry` | new vendor / self-hosted model server |
| **Middleware** | `Middleware` | `PipelineRegistry` | signing, geo allow-list, moderation, compression |
| **Cache backend** | `CacheStore` | `CacheRegistry` | Memcached, semantic/vector cache |
| **Storage engine** | `Repository<T>` + `RepositoryFactory` | `StorageRegistry` | Postgres, DynamoDB, ClickHouse for `requests` |
| **Auth strategy** | `AuthStrategy` | `AuthRegistry` | JWT, OIDC/SSO, mTLS, HMAC signing |
| **Security detector** | `Detector` | `DetectorRegistry` | new PII class, model-based injection detector |
| **Alert channel** | `AlertChannel` | `AlertRegistry` | PagerDuty, Opsgenie, Teams, Discord |
| **Routing strategy** | `RoutingStrategy` | `RoutingRegistry` | cheapest, fastest, weighted, canary |
| **Event bus** | `EventBus` | (config-selected) | Kafka, NATS |
| **Billing client** | `ProviderAdapter.getBilling?` | via provider | vendor billing API |
| **Dashboard panel** | React plugin slot | dashboard registry | custom analytics widget/page |

## 12.2 The uniform plugin contract

Every plugin ships a **manifest** and a **register** function:

```ts
interface Plugin {
  manifest: {
    name: string;                 // "provider:openai", "alert:pagerduty"
    kind: PluginKind;             // provider | middleware | cache | storage | auth |
                                  // detector | alert | routing | eventbus | panel
    version: string;
    configSchema?: JSONSchema;    // validated on load
  };
  register(ctx: PluginContext): void | Promise<void>;
}

interface PluginContext {
  registries: {                   // the plugin adds itself to the right one
    providers: ProviderRegistry;
    middleware: PipelineRegistry;
    cache: CacheRegistry;
    storage: StorageRegistry;
    auth: AuthRegistry;
    detectors: DetectorRegistry;
    alerts: AlertRegistry;
    routing: RoutingRegistry;
  };
  config: Config;                 // typed, validated
  logger: Logger;
}
```

## 12.3 Loading model

```mermaid
flowchart TD
    BOOT[main.ts boot] --> CORE[register built-in plugins]
    CORE --> CFG[read promptshield.config + PLUGINS env]
    CFG --> LOAD[load each declared plugin package]
    LOAD --> VAL[validate manifest + configSchema]
    VAL --> REG[plugin.register ctx -> adds to registry]
    REG --> WIRE[DI container resolves ports from registries]
    WIRE --> START[start server + workers]
```

- **Built-ins** (the 10 providers, Redis cache, Mongo storage, regex detectors, Slack/
  webhook/email channels) register first.
- **External plugins** are declared in config (a `plugins: []` list or `PROMPTSHIELD_PLUGINS`
  env) and loaded from installed npm packages named `@promptshield/plugin-*` or
  `promptshield-plugin-*`. Discovery is explicit (declared), not magic auto-scan — safer for
  enterprise supply-chain review.
- **Validation** — each plugin's `configSchema` is checked before `register`; a bad plugin
  fails fast at boot with a clear error, never at request time.

## 12.4 Example: a new provider plugin (external package)

```
promptshield-plugin-mistral/
├── package.json         # name: "promptshield-plugin-mistral"
└── src/index.ts
```
```ts
export default {
  manifest: { name: "provider:mistral", kind: "provider", version: "1.0.0" },
  register(ctx) {
    ctx.registries.providers.register("mistral", (cfg) => new MistralAdapter(cfg));
  },
} satisfies Plugin;
```
Operator enables it:
```jsonc
// promptshield.config.json
{ "plugins": ["promptshield-plugin-mistral"] }
```
It now appears in `/v1/providers`, is selectable in `POST /v1/chat`, gets health probing,
usage, cost, caching, and dashboards — for free.

## 12.5 Example: a new alert channel plugin

```ts
export default {
  manifest: { name: "alert:pagerduty", kind: "alert", version: "1.0.0",
              configSchema: { type: "object", required: ["routingKey"], properties: {
                routingKey: { type: "string" } } } },
  register(ctx) {
    ctx.registries.alerts.register("pagerduty",
      (cfg) => new PagerDutyChannel(cfg.routingKey));
  },
} satisfies Plugin;
```

## 12.6 Dashboard plugins

The React app exposes **slots** (a nav section + a route). A dashboard plugin registers a
page component and a query hook against the existing control-plane API (or a plugin-provided
endpoint). This keeps custom analytics panels out of the core UI while sharing the design
system and data layer.

## 12.7 Guarantees for plugin authors

- **Stable ports.** Port interfaces are versioned; breaking a port bumps a major and is
  documented in a migration note.
- **Isolation.** A plugin can't reach another plugin's internals — only shared registries and
  the typed `PluginContext`.
- **Observability.** Plugins get a scoped `logger` and can publish/subscribe to events, so a
  provider or detector participates in health, usage, and alerting like a built-in.
- **Testability.** A conformance suite exists per kind (adapter suite for providers, detector
  suite for security, channel suite for alerts). Passing it is the definition of "done."

## 12.8 Why declared, port-based plugins

- Enterprises can **audit** exactly what's loaded (explicit list, validated schemas, no
  runtime code fetching).
- Contributors extend the platform **without forking** — the open-source flywheel: more
  providers/detectors/channels arrive as independent packages.
- The core stays small and stable while the ecosystem grows around the ports — the same way
  Kubernetes grew via CRDs and Kong via plugins. See the [roadmap](13-roadmap.md) for which
  ports open in which phase.
