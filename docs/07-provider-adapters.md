# 7. Provider Adapter Architecture

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.
>
> To add a provider to the shipped code, follow
> [CONTRIBUTING.md](../CONTRIBUTING.md#adding-a-provider).

Providers are the main extension point. Every vendor — OpenAI, Anthropic, Gemini, DeepSeek,
Groq, Fireworks, Together, OpenRouter, Ollama, vLLM — implements **one interface** so the
core never learns a vendor's wire format. Adding a provider is a self-contained folder plus
one registration line.

## 7.1 The `ProviderAdapter` port

Defined in `packages/core/ports`. Concrete adapters live in `packages/providers`.

```ts
interface ProviderAdapter {
  readonly name: ProviderName;                 // "openai" | "anthropic" | ...
  readonly capabilities: ProviderCapabilities; // { chat, stream, embeddings, tools, vision }

  // Core inference — input/output are PromptShield's normalized shapes.
  chat(req: NormalizedChatRequest, ctx: AdapterContext): Promise<NormalizedChatResponse>;
  stream?(req: NormalizedChatRequest, ctx: AdapterContext): AsyncIterable<NormalizedChunk>;
  embeddings?(req: NormalizedEmbeddingRequest, ctx: AdapterContext): Promise<NormalizedEmbeddingResponse>;

  // Metering helpers.
  countTokens(req: NormalizedChatRequest): TokenEstimate;   // pre-flight estimate
  estimateCost(usage: TokenUsage, model: ModelId): Cost;    // from the pricing table

  // Catalog + ops.
  listModels(): ModelDescriptor[];             // ids, context window, modality, pricing
  healthCheck(): Promise<HealthProbe>;         // latency + reachability

  // Optional — only where the provider exposes it.
  getBilling?(ctx: AdapterContext): Promise<BillingInfo>;   // balance/credits/quota
}
```

Supporting types (all in `packages/core`, provider-agnostic):

```ts
type NormalizedChatRequest = {
  model: ModelId;
  messages: Array<{ role: "system"|"user"|"assistant"|"tool"; content: Content; name?: string }>;
  params?: { temperature?; maxTokens?; topP?; stop?; tools?; toolChoice?; stream?; ... };
  metadata?: Record<string, unknown>;
};

type NormalizedChatResponse = {
  message: { role: "assistant"; content: Content; toolCalls?: ToolCall[] };
  usage: TokenUsage;               // { promptTokens, completionTokens, totalTokens }
  finishReason: "stop"|"length"|"tool_calls"|"content_filter"|"error";
  raw?: unknown;                   // original provider payload, kept for debugging
};

type AdapterContext = {
  credential: ProviderCredential;  // resolved from secret manager, never logged
  baseUrl?: string;                // override for OpenRouter/self-hosted/proxies
  signal: AbortSignal;             // timeouts / client aborts
  correlationId: string;
  logger: Logger;
};
```

## 7.2 Responsibilities of an adapter

An adapter owns **only** the translation layer:

1. **Map request:** normalized → provider wire format.
2. **Call:** issue the HTTP(S) request (reuse `BaseHttpProvider` for OpenAI-compatible APIs).
3. **Map response:** provider payload → `NormalizedChatResponse`, including a **uniform token
   usage** (some providers omit usage on stream — the adapter reconstructs it via
   `countTokens`).
4. **Map errors:** provider error → typed `ProviderError` (rate-limit, auth, overloaded,
   invalid-model, timeout) so the gateway reacts uniformly.
5. **Price:** keep a model→pricing table for `estimateCost`.
6. **Probe health:** a cheap `healthCheck` (e.g. models list or a 1-token ping).

It does **not** do auth, rate limiting, budgets, caching, or logging — those are the
gateway's job, so every provider gets them for free.

## 7.3 Registry + factory

```ts
class ProviderRegistry {
  register(name: ProviderName, factory: (cfg: ProviderConfig) => ProviderAdapter): void;
  create(name: ProviderName, cfg: ProviderConfig): ProviderAdapter;   // instantiates
  has(name: ProviderName): boolean;
  list(): ProviderName[];
}
```

Built-ins self-register at boot; third-party providers register the same way (see
[plugin system](12-plugin-system.md)):

```ts
// packages/providers/src/index.ts
export function registerBuiltInProviders(reg: ProviderRegistry) {
  reg.register("openai",     (c) => new OpenAIAdapter(c));
  reg.register("anthropic",  (c) => new AnthropicAdapter(c));
  reg.register("gemini",     (c) => new GeminiAdapter(c));
  reg.register("deepseek",   (c) => new DeepSeekAdapter(c));
  reg.register("groq",       (c) => new GroqAdapter(c));
  reg.register("fireworks",  (c) => new FireworksAdapter(c));
  reg.register("together",   (c) => new TogetherAdapter(c));
  reg.register("openrouter", (c) => new OpenRouterAdapter(c));
  reg.register("ollama",     (c) => new OllamaAdapter(c));
  reg.register("vllm",       (c) => new VLLMAdapter(c));
}
```

At request time the router resolves the adapter instance for the request's provider (adapter
instances are cached per `providerConfig`).

```mermaid
graph LR
    CHAT[ChatService] -->|provider+model| ROUTER[RoutingStrategy]
    ROUTER --> REG[ProviderRegistry]
    REG -->|adapter instance| ADP[ProviderAdapter]
    ADP -->|HTTP| VENDOR[(Vendor API)]
    ADP --> BASE[BaseHttpProvider<br/>retry · timeout · circuit-breaker]
```

## 7.4 Base classes (reduce per-provider work)

- **`BaseAdapter`** — retry with backoff, timeout/abort, error normalization, usage
  reconstruction, pricing lookup. Every adapter extends it.
- **`BaseHttpProvider`** — for the many OpenAI-compatible endpoints (Groq, Together,
  Fireworks, DeepSeek, OpenRouter, vLLM, local OpenAI-shaped servers). New OpenAI-compatible
  providers often need only a base URL, an auth header, and a pricing table.

| Provider | Wire family | Notes |
|----------|-------------|-------|
| OpenAI | OpenAI | reference implementation |
| Anthropic | Anthropic Messages | distinct message/tool shape → dedicated mapper |
| Gemini | Google GenAI | distinct schema; `contents`/`parts` mapping |
| DeepSeek, Groq, Fireworks, Together, OpenRouter, vLLM | OpenAI-compatible | extend `BaseHttpProvider` |
| Ollama | Ollama local | local, no billing, health = daemon ping |

## 7.5 Circuit breaker & resilience

`BaseAdapter` wraps each provider in a **circuit breaker** keyed by `provider+model`. On a
run of failures the breaker opens, health flips to `down` (emitting
`provider.health.changed`), and — once routing strategies land — the router skips it and
uses a fallback. Timeouts, retries (idempotent calls only), and backoff are configured per
provider via `providerConfig`.

## 7.6 Adding a new provider (contributor checklist)

1. `packages/providers/src/<name>/` with `<name>.adapter.ts` (extend `BaseAdapter` or
   `BaseHttpProvider`), a `pricing.ts` table, and `mappers.ts` if the wire format differs.
2. Implement `chat` (+ `stream`/`embeddings` if supported), `countTokens`, `estimateCost`,
   `listModels`, `healthCheck`; add `getBilling` only if the vendor exposes it.
3. Register in `packages/providers/src/index.ts`.
4. Add fixtures + contract tests (see below).
5. Document supported models/capabilities in the adapter's README.

No change to core, services, or the dashboard is required — the new provider appears in
`/v1/providers` and every dashboard automatically.

## 7.7 Adapter contract tests

A shared **conformance suite** runs against every adapter (with recorded fixtures) to
guarantee uniform behavior: normalized response shape, token-usage presence, error mapping,
streaming chunk shape, and pricing sanity. An adapter is "done" only when it passes the
suite — this is what keeps 10+ providers behaving identically to the gateway and lets
contributors add providers with confidence.
