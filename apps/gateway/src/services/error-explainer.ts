/**
 * ErrorExplainerService — turns a failed request's error metadata into a plain-language
 * explanation + fix, by asking a configured LLM. Calls a provider adapter directly (no budget,
 * cache, or metering) since this is an operator convenience, not billable traffic. Picks the
 * first credentialed provider (preferring the gateway default) as the "assistant"; the mock
 * provider is skipped because its echo output can't explain anything. Powers the Logs page's
 * one-click "Explain with AI".
 */
import {
  type CredentialResolver,
  type ProviderRegistry,
  ForbiddenError,
  ProviderError,
} from '@promptshield/core';
import { pickAssistant } from './assistant';

/**
 * Grounds the model in PromptShield's error taxonomy so it doesn't misattribute gateway-side
 * failures (budget, rate limit, security, auth) to the upstream provider's account. Without this,
 * models assume e.g. BUDGET_EXCEEDED is the provider's billing cap — it is PromptShield's own.
 */
const SYSTEM_PROMPT = `You are a senior site-reliability engineer for PromptShield, a self-hosted API gateway that sits IN FRONT OF LLM providers (OpenAI, DeepSeek, Anthropic, etc.). A failed request's error can originate from PromptShield's own governance layer OR from the upstream provider. Use this taxonomy — do NOT assume the provider is at fault unless the error type says so, and never invent provider-account advice for a gateway-side error:

- invalid_request / INVALID_REQUEST: request malformed by PromptShield validation (unknown model id, bad params, missing messages). Fix: correct the request.
- unauthorized / UNAUTHORIZED: the caller's PromptShield API key or JWT is missing/invalid/expired. This is the PromptShield key, NOT the provider key.
- forbidden / FORBIDDEN: the caller's PromptShield API key lacks the required scope, provider allow-list entry, or RBAC role.
- security_blocked / SECURITY_BLOCKED: PromptShield's security scanner blocked the prompt (e.g. prompt injection or a detected secret). Gateway-side.
- rate_limited / RATE_LIMITED: PromptShield's OWN requests-per-minute limit was hit — NOT the provider's rate limit. Fix: slow down or raise the RPM policy in PromptShield.
- budget_exceeded / BUDGET_EXCEEDED: the request's projected cost would exceed a spend budget CONFIGURED IN PROMPTSHIELD (per org/project), enforced by PromptShield's BudgetService. This is NOT the provider account's billing or credit limit. Fix: raise/adjust the budget on the PromptShield Budgets page, or wait for the daily/monthly budget window to reset.
- provider_error / PROVIDER_ERROR: the upstream provider returned an error — this one IS provider-side; read the message.
- provider_unavailable / PROVIDER_UNAVAILABLE: provider unreachable or its circuit breaker is open.
- provider_timeout / PROVIDER_TIMEOUT: provider did not respond within the timeout.
- internal_error / INTERNAL_ERROR: an unexpected PromptShield bug.

Base your answer on the actual error type/code/message given. For a gateway-side error, direct the fix to PromptShield configuration, not the provider's account. Be concise: 2-4 sentences, no preamble, no markdown headings.`;

export interface ExplainInput {
  provider?: string;
  model?: string;
  status?: string;
  error?: { type?: string; code?: string; message?: string } | null;
}

export interface ExplainResult {
  explanation: string;
  via: { provider: string; model: string };
}

export class ErrorExplainerService {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly credentials: CredentialResolver,
    private readonly defaultProvider: string,
    private readonly timeoutMs: number,
  ) {}

  /** `allowedProviders` is the caller's key allowlist (null = any); the explanation honours it. */
  async explain(
    input: ExplainInput,
    allowedProviders: readonly string[] | null = null,
  ): Promise<ExplainResult> {
    const assistant = await pickAssistant(
      this.registry,
      this.credentials,
      this.defaultProvider,
      allowedProviders,
    );
    if (!assistant) {
      // Distinguish "this key may not use any configured provider" from "nothing is configured".
      if (
        allowedProviders &&
        (await pickAssistant(this.registry, this.credentials, this.defaultProvider))
      ) {
        throw new ForbiddenError(
          `this API key's provider allowlist (${allowedProviders.join(', ') || 'empty'}) excludes every provider configured to explain errors`,
        );
      }
      throw new ProviderError(
        'No AI provider is configured to generate an explanation. Set a provider API key (e.g. DEEPSEEK_API_KEY) and retry.',
        'none',
      );
    }
    const { provider, model, credential } = assistant;
    const adapter = this.registry.create(provider, credential);

    const res = await adapter.chat(
      {
        provider,
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildPrompt(input) },
        ],
        params: { temperature: 0, maxTokens: 300 },
      },
      { credential, signal: AbortSignal.timeout(this.timeoutMs), correlationId: 'explain' },
    );

    return { explanation: res.message.content.trim(), via: { provider, model } };
  }
}

function buildPrompt(input: ExplainInput): string {
  const lines = ['A request routed through the gateway failed.'];
  if (input.provider) lines.push(`Provider: ${input.provider}`);
  if (input.model) lines.push(`Model: ${input.model}`);
  if (input.status) lines.push(`Status: ${input.status}`);
  if (input.error?.type) lines.push(`Error type: ${input.error.type}`);
  if (input.error?.code) lines.push(`Error code: ${input.error.code}`);
  if (input.error?.message) lines.push(`Error message: "${input.error.message}"`);
  lines.push('Explain the most likely cause and how to fix it.');
  return lines.join('\n');
}
