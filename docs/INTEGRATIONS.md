# Integrations

PromptShield speaks the **OpenAI Chat Completions wire format**, so most tools that let you set an
OpenAI base URL + API key work with a one- or two-line change. Point them at:

```
Base URL:  http://localhost:8080/v1
API key:   psk_your_key            (psk_dev_local in local/dev)
Model:     "provider/model"        e.g. openai/gpt-4o-mini, anthropic/claude-sonnet-5-5, groq/llama-3.1-8b-instant
```

You get cost tracking, caching, routing/fallback, budgets, and **security redaction/blocking** with no
app code beyond the base URL. Full details in the [Integration Manual](INTEGRATION.md).

**What carries over:** text chat (system/user/assistant messages, temperature, max tokens, stop) and
streaming. **What doesn't:** tool / function calling, `response_format` (JSON mode, structured
outputs), and image or file content — multi-part content is flattened to text. Features built on those
(agents that call tools, vision prompts) won't work through the gateway; see
[compatibility limits](INTEGRATION.md#compatibility-limits).

## Works with

| Tool | How | Notes |
|---|---|---|
| **OpenAI SDK** (Python/JS) | `base_url` + `api_key` | ✅ Chat + streaming. |
| **Anthropic SDK** (Python/JS) | `base_url` → `/v1/messages` | ✅ Text messages + streaming. |
| **LangChain** (Python/JS) | `ChatOpenAI(base_url=…)` | ✅ Chat; not tool-calling agents. |
| **LlamaIndex** | `OpenAILike(api_base=…)` | ✅ Chat. |
| **Vercel AI SDK** | `createOpenAI({ baseURL })` + `.chat(modelId)` | ✅ Only via `.chat()` — the default model calls `/v1/responses`. |
| **LiteLLM** | OpenAI-compatible endpoint | ✅ Prefix the model with an extra `openai/`. |
| **Continue** (VS Code/JetBrains) | `apiBase` in config | ✅ Chat/edit; not tool-based agent features. |
| **Cursor** | Override OpenAI base URL | ⚠️ Needs a publicly reachable URL, not `localhost`. |
| **n8n** | OpenAI credential base URL | ✅ Chat nodes; not tool-using AI Agent nodes. |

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

`bind_tools()` / `with_structured_output()` rely on tool calling or `response_format`, which aren't
proxied.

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

AI SDK 5+ sends `provider(modelId)` to the OpenAI **Responses** API (`/v1/responses`), which
PromptShield doesn't implement (`404`). Use `.chat(modelId)` to target Chat Completions:

```ts
import { createOpenAI } from "@ai-sdk/openai";
import { generateText } from "ai";

const promptshield = createOpenAI({
  baseURL: "http://localhost:8080/v1",
  apiKey: "psk_dev_local",
});

const { text } = await generateText({
  model: promptshield.chat("openai/gpt-4o-mini"),
  prompt: "Hello!",
});
```

## LiteLLM (Python)

Point LiteLLM at PromptShield as an OpenAI-compatible endpoint (stack them — LiteLLM for breadth,
PromptShield in front for security + governance). LiteLLM reads the first `openai/` as *its own*
provider prefix and strips it before sending, so add one more:

```python
import litellm

resp = litellm.completion(
    model="openai/openai/gpt-4o-mini",   # LiteLLM strips "openai/" → PromptShield gets "openai/gpt-4o-mini"
    api_base="http://localhost:8080/v1",
    api_key="psk_dev_local",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

With a single prefix (`openai/gpt-4o-mini`) PromptShield receives `gpt-4o-mini` and routes it to
`DEFAULT_PROVIDER`.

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

Settings → **Models** → OpenAI API Key: set the key to your `psk_` key and enable **Override OpenAI
Base URL**, then add a custom model such as `openai/gpt-4o-mini`.

Cursor sends custom-base-URL requests from **its own servers**, not from your machine, so
`http://localhost:8080` is unreachable. Expose the gateway on a public HTTPS URL (a deployment or a
tunnel) with a dedicated, low-privilege key. Cursor's built-in features still call Cursor's backend;
only the OpenAI-compatible calls go through PromptShield.

## n8n

Create an **OpenAI** credential, set **Base URL** to the gateway's `/v1` URL (reachable from where n8n
runs) and the API key to your `psk_` key. OpenAI chat nodes then flow through PromptShield. Embedding
nodes work too, but `/v1/embeddings` routes to `DEFAULT_PROVIDER` (it has no `provider/model` slug), so
set that to an embeddings-capable provider such as `openai`.

## curl (baseline)

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer psk_dev_local" -H "Content-Type: application/json" \
  -d '{"model":"openai/gpt-4o-mini","messages":[{"role":"user","content":"Hello!"}]}'
```

---

**Don't see your tool?** If it supports a custom OpenAI base URL and Chat Completions, it works — set
base URL + `psk_` key. Otherwise open a [feature request](https://github.com/shrey1407/promptshield/issues/new/choose).
