/**
 * TemplateService — versioned prompt templates with sticky A/B assignment. A request may send
 * `prompt_template: { id, variables }` instead of raw messages; the service renders the chosen
 * variant (weighted, sticky per stableKey so a user always sees the same variant) and reports
 * which variant ran for per-variant metrics. See docs/15-development-plan.md (P6.4).
 */
import {
  type ChatMessage,
  type PromptTemplate,
  type PromptTemplateRepository,
  type PromptVariant,
  InvalidRequestError,
} from '@promptshield/core';

export interface RenderResult {
  messages: ChatMessage[];
  variantId: string;
  variantLabel: string;
}

export class TemplateService {
  constructor(private readonly repo: PromptTemplateRepository) {}

  async render(
    organizationId: string,
    templateId: string,
    variables: Record<string, string>,
    stableKey: string,
  ): Promise<RenderResult> {
    const template = await this.repo.findById(templateId);
    if (!template || template.organizationId !== organizationId) {
      throw new InvalidRequestError(`prompt template '${templateId}' not found`);
    }
    if (template.variants.length === 0) {
      throw new InvalidRequestError(`prompt template '${templateId}' has no variants`);
    }
    const variant = pickVariant(template, stableKey);
    const messages = variant.messages.map((m) => ({ ...m, content: interpolate(m.content, variables) }));
    return { messages, variantId: variant.id, variantLabel: variant.label };
  }
}

/** Weighted, deterministic (sticky) A/B pick by hashing stableKey into the weight range. */
function pickVariant(template: PromptTemplate, stableKey: string): PromptVariant {
  const weights = template.variants.map((v) => Math.max(0, v.weight) || 1);
  const total = weights.reduce((s, w) => s + w, 0);
  const point = ((hash(stableKey) % 100000) / 100000) * total;
  let acc = 0;
  for (let i = 0; i < template.variants.length; i += 1) {
    acc += weights[i]!;
    if (point < acc) return template.variants[i]!;
  }
  return template.variants[template.variants.length - 1]!;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function interpolate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars?.[k] ?? '');
}
