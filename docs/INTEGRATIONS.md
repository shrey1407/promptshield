# Integrations

PromptShield speaks the **OpenAI wire format**, so anything that lets you set an OpenAI base URL +
API key works with a one- or two-line change. Point it at:

```
Base URL:  http://localhost:8080/v1
API key:   psk_your_key            (psk_dev_local in local/dev)
Model:     "provider/model"        e.g. openai/gpt-4o-mini, anthropic/claude-sonnet-5-5, groq/llama-3.1-8b-instant
```

You get cost tracking, caching, routing/fallback, budgets, and **security redaction/blocking** for
free — no app code beyond the base URL. Full details in the [Integration Manual](INTEGRATION.md).

## Works with

| Tool | How | Status |
|---|---|---|
| **OpenAI SDK** (Python/JS) | `base_url` + `api_key` | ✅ |
| **Anthropic SDK** (Python/JS) | `base_url` → `/v1/messages` | ✅ |
| **LangChain** (Python/JS) | `ChatOpenAI(base_url=…)` | ✅ |
| **LlamaIndex** | `OpenAILike(api_base=…)` | ✅ |
| **Vercel AI SDK** | `createOpenAI({ baseURL })` | ✅ |
| **LiteLLM** | OpenAI-compatible endpoint | ✅ |
| **Continue** (VS Code/JetBrains) | `apiBase` in config | ✅ |
| **Cursor** | Override OpenAI base URL | ✅ |
| **n8n** | OpenAI credential base URL | ✅ |

---

## LangChain

**Python**
```python
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    base_url="http://localhost:8080/v1",
    api_key="psk_dev_local",
    model="openai/gpt-4o-mini",
)
print(llm.invoke("Hello!").content)
```

**JavaScript / TypeScript**
```ts
import { ChatOpenAI } from "@langchain/openai";

const llm = new ChatOpenAI({
  model: "anthropic/claude-sonnet-5-5",
  apiKey: "psk_dev_local",
  configuration: { baseURL: "http://localhost:8080/v1" },
});
console.log((await llm.invoke("Hello!")).content);
```

## LlamaIndex (Python)

Use `OpenAILike` (not `OpenAI`, which pins to known model names):

```python
from llama_index.llms.openai_like import OpenAILike

llm = OpenAILike(
    api_base="http://localhost:8080/v1",
    api_key="psk_dev_local",
    model="openai/gpt-4o-mini",
    is_chat_model=True,
)
print(llm.complete("Hello!"))
```

## Vercel AI SDK (TypeScript)

```ts
import { createOpenAI } from "@ai-sdk/openai";
import { generateText } from "ai";

const promptshield = createOpenAI({
  baseURL: "http://localhost:8080/v1",
  apiKey: "psk_dev_local",
});

const { text } = await generateText({
  model: promptshield("openai/gpt-4o-mini"),
  prompt: "Hello!",
});
```

## LiteLLM (Python)

Point LiteLLM at PromptShield as an OpenAI-compatible endpoint (stack them — LiteLLM for breadth,
PromptShield in front for security + governance):

```python
import litellm

resp = litellm.completion(
    model="openai/gpt-4o-mini",              # provider/model for PromptShield
    api_base="http://localhost:8080/v1",
    api_key="psk_dev_local",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

## Continue (VS Code / JetBrains)

`~/.continue/config.json`:

```json
{
  "models": [
    {
      "title": "PromptShield · GPT-4o mini",
      "provider": "openai",
      "model": "openai/gpt-4o-mini",
      "apiBase": "http://localhost:8080/v1",
      "apiKey": "psk_dev_local"
    }
  ]
}
```

## Cursor

Settings → **Models** → OpenAI API Key: set the key to `psk_dev_local` and enable **Override OpenAI
Base URL** → `http://localhost:8080/v1`. Add a custom model named `openai/gpt-4o-mini`. (Cursor's
cloud features still call Cursor's own backend; the OpenAI-compatible calls route through PromptShield.)

## n8n

Create an **OpenAI** credential, set **Base URL** to `http://localhost:8080/v1` and the API key to your
`psk_` key. Any OpenAI node (Chat, Embeddings) then flows through PromptShield.

## curl (baseline)

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer psk_dev_local" -H "Content-Type: application/json" \
  -d '{"model":"openai/gpt-4o-mini","messages":[{"role":"user","content":"Hello!"}]}'
```

---

**Don't see your tool?** If it supports a custom OpenAI base URL, it works — set base URL +
`psk_` key. Otherwise open a [feature request](https://github.com/shrey1407/promptshield/issues/new/choose).
