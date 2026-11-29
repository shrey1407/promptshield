# 10. Sequence Diagrams

> Original design document (pre-implementation). The shipped system is described in
> [ARCHITECTURE.md](ARCHITECTURE.md); details here may differ.

Mermaid sequence diagrams for the flows that matter. They render inline on GitHub.

## 10.1 Chat request — cache miss (happy path)

```mermaid
sequenceDiagram
    autonumber
    participant App as Client App
    participant GW as Gateway (pipeline)
    participant R as Redis
    participant M as MongoDB
    participant AD as ProviderAdapter
    participant V as Vendor API
    participant BUS as Event Bus
    participant W as Workers

    App->>GW: POST /v1/chat (Bearer psk_...)
    GW->>R: auth:key:{hash} (lookup)
    alt cache miss
        GW->>M: load apiKey + policy
        GW->>R: cache resolved key+policy
    end
    GW->>R: rate-limit consume (429 if empty)
    GW->>R: budget remaining (estimate vs cap)
    GW->>GW: security scan (block/redact/log)
    GW->>R: cache GET {keyHash}
    R-->>GW: miss
    GW->>AD: chat(NormalizedChatRequest)
    AD->>V: provider-formatted request
    V-->>AD: provider response
    AD-->>GW: NormalizedChatResponse + usage
    GW->>AD: estimateCost(usage, model)
    GW->>R: cache SET {keyHash} (TTL)
    GW->>R: budget INCR actual spend
    GW-->>App: 200 { message, usage, cost, cache.hit=false }
    GW--)BUS: request.completed
    BUS--)W: usage-recorder -> requests
    BUS--)W: aggregator -> costRollups
```

## 10.2 Chat request — cache hit

```mermaid
sequenceDiagram
    autonumber
    participant App as Client App
    participant GW as Gateway
    participant R as Redis
    participant BUS as Event Bus

    App->>GW: POST /v1/chat
    GW->>R: auth + rate-limit + budget check
    GW->>GW: security scan
    GW->>R: cache GET {keyHash}
    R-->>GW: HIT (normalized response)
    GW-->>App: 200 { ..., cache.hit=true, cost.amount=0 }
    GW--)BUS: cache.hit (tokensSaved, costSaved)
    Note over GW,R: no provider call, no spend increment
```

## 10.3 Streaming response (SSE)

```mermaid
sequenceDiagram
    autonumber
    participant App
    participant GW as Gateway
    participant AD as ProviderAdapter
    participant V as Vendor API
    participant BUS as Event Bus

    App->>GW: POST /v1/chat { stream:true }
    GW->>GW: pipeline (auth..cache) as usual
    GW->>AD: stream(request)
    AD->>V: streaming request
    loop each chunk
        V-->>AD: delta
        AD-->>GW: NormalizedChunk
        GW-->>App: data: {chunk}
    end
    GW-->>App: data: [DONE]
    GW->>GW: sum usage from chunks
    GW--)BUS: request.completed (usage, latency)
```

## 10.4 Policy rejections (rate limit / budget / security)

```mermaid
sequenceDiagram
    autonumber
    participant App
    participant GW as Gateway
    participant R as Redis
    participant BUS as Event Bus

    App->>GW: POST /v1/chat
    GW->>R: rate-limit consume
    alt bucket empty
        GW-->>App: 429 rate_limited (Retry-After)
        GW--)BUS: ratelimit.exceeded
    else within limit
        GW->>R: budget remaining
        alt over hard cap
            GW-->>App: 402 budget_exceeded
            GW--)BUS: budget.exceeded
        else within budget
            GW->>GW: security scan
            alt violation + policy=block
                GW-->>App: 422 security_blocked
                GW--)BUS: security.violation
            else pass
                GW->>GW: continue to provider
            end
        end
    end
```

## 10.5 Provider failure + fallback (roadmap routing)

```mermaid
sequenceDiagram
    autonumber
    participant GW as Gateway
    participant RT as RoutingStrategy
    participant CB as CircuitBreaker
    participant A1 as Adapter: primary
    participant A2 as Adapter: fallback
    participant BUS as Event Bus

    GW->>RT: select(provider,model)
    RT-->>GW: [primary, fallback...]
    GW->>CB: call primary
    CB->>A1: chat()
    A1-->>CB: error / timeout
    CB-->>GW: ProviderError (breaker trips)
    GW--)BUS: provider.health.changed (primary=down)
    GW->>A2: chat() (fallback)
    A2-->>GW: NormalizedChatResponse
    GW-->>GW: return (degraded flag set)
```

## 10.6 API key creation (control plane + audit)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Dashboard
    participant CP as Control Plane API
    participant M as MongoDB
    participant BUS as Event Bus

    UI->>CP: POST /api/api-keys { projectId, scopes }
    CP->>CP: generate secret psk_...; hash it
    CP->>M: insert apiKey (hash only)
    CP-->>UI: 201 { id, secret }  // secret shown ONCE
    CP--)BUS: audit.action (apiKey.created)
    BUS--)M: audit-recorder -> auditLogs
```

## 10.7 Provider health probing

```mermaid
sequenceDiagram
    autonumber
    participant HP as Health Prober (worker)
    participant REG as ProviderRegistry
    participant AD as ProviderAdapter
    participant V as Vendor API
    participant M as MongoDB
    participant BUS as Event Bus

    loop interval
        HP->>REG: list enabled providers
        HP->>AD: healthCheck()
        AD->>V: cheap ping / models
        V-->>AD: latency + status
        AD-->>HP: HealthProbe
        HP->>M: upsert providerHealth
        alt status changed
            HP--)BUS: provider.health.changed
        end
    end
```

## 10.8 Budget alert end-to-end

```mermaid
sequenceDiagram
    autonumber
    participant GW as Gateway
    participant BUS as Event Bus
    participant AE as Alert Engine
    participant M as MongoDB
    participant CH as AlertChannel (Slack)

    GW--)BUS: budget.threshold (0.8)
    BUS--)AE: evaluate rules
    AE->>M: upsert alert (firing)
    AE--)BUS: alert.triggered
    BUS--)CH: dispatch (throttled, deduped)
    CH-->>CH: POST Slack webhook
```
