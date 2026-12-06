/**
 * Catalog of OpenAI-compatible providers. Adding one of this family = one entry here
 * (name, base URL, model+pricing table). These are curated defaults — `/api/models/live` lists a
 * provider's full, current model set. Model ids were last checked against each provider's own model
 * list in 2026-12; prices are list prices (micro-USD per 1K tokens) from the provider's pricing page
 * or OpenRouter's first-party listing. `usd(0, 0)` on a paid provider means "price unknown": such
 * requests are flagged `pricingUnknown`, and blocking budgets refuse them rather than count $0.
 */
import type { ModelDescriptor, ProviderCapabilities, ProviderName } from '@promptshield/core';
import type { BillingSpec } from './base/openai-compatible.adapter';

export interface CompatProviderDef {
  name: ProviderName;
  defaultBaseUrl: string;
  authScheme?: 'bearer' | 'none';
  capabilities: ProviderCapabilities;
  models: ModelDescriptor[];
  billing?: BillingSpec;
}

const usd = (inputPer1kMicros: number, outputPer1kMicros: number) => ({
  inputPer1kMicros,
  outputPer1kMicros,
  currency: 'USD',
});

export const OPENAI_COMPATIBLE_PROVIDERS: CompatProviderDef[] = [
  {
    name: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    capabilities: { chat: true, stream: true, embeddings: true },
    models: [
      { id: 'gpt-4o', contextWindow: 128_000, pricing: usd(2_500, 10_000) },
      { id: 'gpt-4o-mini', contextWindow: 128_000, pricing: usd(150, 600) },
      { id: 'gpt-5-mini', contextWindow: 400_000, pricing: usd(250, 2_000) },
      { id: 'text-embedding-3-small', contextWindow: 8_191, pricing: usd(20, 0) },
      { id: 'text-embedding-3-large', contextWindow: 8_191, pricing: usd(130, 0) },
    ],
  },
  {
    name: 'deepseek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      // Peak-hour list prices (off-peak is half; cached input is cheaper).
      { id: 'deepseek-flash', contextWindow: 1_000_000, pricing: usd(300, 1_200) },
      { id: 'deepseek-v4-pro', contextWindow: 1_000_000, pricing: usd(1_320, 3_960) },
    ],
    // GET https://api.deepseek.com/user/balance (Bearer) → balance_infos[0].total_balance
    billing: {
      url: 'https://api.deepseek.com/user/balance',
      extract: (data) => {
        const info = (
          data as { balance_infos?: Array<{ currency: string; total_balance: string }> }
        ).balance_infos?.[0];
        if (!info) return null;
        return {
          balanceMicros: Math.round(parseFloat(info.total_balance) * 1_000_000),
          currency: info.currency,
        };
      },
    },
  },
  {
    name: 'groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      { id: 'llama-3.3-70b-versatile', contextWindow: 128_000, pricing: usd(590, 790) },
      { id: 'llama-3.1-8b-instant', contextWindow: 128_000, pricing: usd(50, 80) },
    ],
  },
  {
    name: 'fireworks',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      {
        id: 'accounts/fireworks/models/deepseek-v4p1-flash',
        contextWindow: 1_000_000,
        pricing: usd(0, 0), // price unknown — see header
      },
    ],
  },
  {
    name: 'together',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      {
        id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
        contextWindow: 128_000,
        pricing: usd(880, 880),
      },
    ],
  },
  {
    name: 'openrouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      { id: 'openai/gpt-4o-mini', contextWindow: 128_000, pricing: usd(150, 600) },
      { id: 'anthropic/claude-sonnet-5.5', contextWindow: 1_000_000, pricing: usd(2_000, 10_000) },
    ],
    // GET https://openrouter.ai/api/v1/credits (Bearer) → data.{total_credits,total_usage}.
    // Free-tier accounts have $0 purchased with small usage, so remaining can go slightly
    // negative — clamp to 0 (OpenRouter blocks at negative anyway).
    billing: {
      url: 'https://openrouter.ai/api/v1/credits',
      extract: (data) => {
        const d = (data as { data?: { total_credits?: number; total_usage?: number } }).data;
        if (d?.total_credits == null) return null;
        const remaining = d.total_credits - (d.total_usage ?? 0);
        return { balanceMicros: Math.max(0, Math.round(remaining * 1_000_000)), currency: 'USD' };
      },
    },
  },
  {
    name: 'vllm',
    defaultBaseUrl: 'http://localhost:8000/v1',
    authScheme: 'none',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [{ id: 'local-model', contextWindow: 32_000, pricing: usd(0, 0) }],
  },
  {
    name: 'ollama',
    defaultBaseUrl: 'http://localhost:11434/v1',
    authScheme: 'none',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      { id: 'llama3.2', contextWindow: 128_000, pricing: usd(0, 0) },
      { id: 'qwen2.5', contextWindow: 128_000, pricing: usd(0, 0) },
    ],
  },
  {
    // GMI Cloud — OpenAI-compatible inference (key: GMI_API_KEY). Pricing varies per model;
    // 0 = unknown, set from your plan. No public balance API → billing not exposed.
    name: 'gmi',
    defaultBaseUrl: 'https://api.gmi-serving.com/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      { id: 'deepseek-ai/DeepSeek-V3.2', contextWindow: 128_000, pricing: usd(0, 0) },
      { id: 'openai/gpt-4o', contextWindow: 128_000, pricing: usd(0, 0) },
      { id: 'anthropic/claude-sonnet-4.5', contextWindow: 200_000, pricing: usd(0, 0) },
    ],
  },
  {
    // Alibaba DashScope (Qwen) — OpenAI-compatible mode (key: DASHSCOPE_API_KEY). Pricing
    // approximate; adjust per region/plan. Balance lives in Alibaba Cloud billing (no key API).
    name: 'dashscope',
    defaultBaseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      { id: 'qwen-plus', contextWindow: 131_000, pricing: usd(400, 1_200) },
      { id: 'qwen-max', contextWindow: 32_000, pricing: usd(1_600, 6_400) },
    ],
  },
  {
    // SiliconFlow — OpenAI-compatible inference (key: SILICONFLOW_API_KEY) with a balance API.
    name: 'siliconflow',
    defaultBaseUrl: 'https://api.siliconflow.com/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', contextWindow: 64_000, pricing: usd(0, 0) },
      { id: 'Qwen/Qwen2.5-72B-Instruct', contextWindow: 32_000, pricing: usd(0, 0) },
    ],
    // GET /v1/user/info (Bearer) → data.totalBalance
    billing: {
      url: 'https://api.siliconflow.com/v1/user/info',
      extract: (data) => {
        const d = (data as { data?: { totalBalance?: string; balance?: string } }).data;
        const bal = d?.totalBalance ?? d?.balance;
        if (bal == null) return null;
        return { balanceMicros: Math.round(parseFloat(bal) * 1_000_000), currency: 'USD' };
      },
    },
  },
  {
    // Moonshot / Kimi — OpenAI-compatible (key: MOONSHOT_API_KEY). Default is the international
    // platform (.ai); for the China platform set MOONSHOT_BASE_URL=https://api.moonshot.cn/v1
    // (the balance URL below is .ai — a .cn key will 401 there, which the card surfaces).
    name: 'moonshot',
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    capabilities: { chat: true, stream: true, embeddings: false },
    models: [
      // K2 models retire at the end of 2026; prices unknown — see header.
      { id: 'kimi-k3', contextWindow: 1_000_000, pricing: usd(0, 0) },
      { id: 'kimi-k3.1-pro', contextWindow: 1_000_000, pricing: usd(0, 0) },
    ],
    // GET /v1/users/me/balance (Bearer) → data.available_balance
    billing: {
      url: 'https://api.moonshot.ai/v1/users/me/balance',
      extract: (data) => {
        const d = (data as { data?: { available_balance?: number } }).data;
        if (d?.available_balance == null) return null;
        return { balanceMicros: Math.round(d.available_balance * 1_000_000), currency: 'USD' };
      },
    },
  },
];
