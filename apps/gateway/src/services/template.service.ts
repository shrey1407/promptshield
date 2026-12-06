/**
 * TemplateService — versioned prompt templates with A/B assignment. A request may send
 * `prompt_template: { id, variables }` instead of raw messages; the service renders the chosen
 * variant and reports which one ran for per-variant metrics. Assignment is weighted and sticky per
 * END USER (the caller's own user id, e.g. `metadata.user`) — never per API key, whose owner is the
 * same for every caller. With no end-user id, each request is assigned independently.
 * See docs/15-development-plan.md (P6.4).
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
  constructor(
    private readonly repo: PromptTemplateRepository,
    /** Uniform [0, 1) source for non-sticky assignment (injectable for tests). */
    private readonly random: () => number = Math.random,
  ) {}

  async render(
    organizationId: string,
    templateId: string,
    variables: Record<string, string>,
    endUserId?: string,
  ): Promise<RenderResult> {
    const template = await this.repo.findById(templateId);
    if (!template || template.organizationId !== organizationId) {
      throw new InvalidRequestError(`prompt template '${templateId}' not found`);
    }
    if (template.variants.length === 0) {
      throw new InvalidRequestError(`prompt template '${templateId}' has no variants`);
    }
    const point = endUserId
      ? (hash(`${endUserId}:${templateId}`) % 100_000) / 100_000
      : this.random();
    const variant = pickVariant(template, point);
    const messages = variant.messages.map((m) => ({
      ...m,
      content: interpolate(m.content, variables),
    }));
    return { messages, variantId: variant.id, variantLabel: variant.label };
  }
}

/** Weighted pick at `point` ∈ [0, 1). Weight-0 variants are switched off, never selected. */
function pickVariant(template: PromptTemplate, point: number): PromptVariant {
  const live = template.variants.filter((v) => Number.isFinite(v.weight) && v.weight > 0);
  if (live.length === 0) {
    throw new InvalidRequestError(
      `prompt template '${template.id}' has no active variants (every weight is 0)`,
    );
  }
  const total = live.reduce((s, v) => s + v.weight, 0);
  let acc = 0;
  for (const v of live) {
    acc += v.weight;
    if (point * total < acc) return v;
  }
  return live[live.length - 1]!;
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
