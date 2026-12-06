import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  type AuthPrincipal,
  type PromptTemplate,
  type PromptTemplateRepository,
  type ScorecardRepository,
  ForbiddenError,
  InvalidRequestError,
} from '@promptshield/core';
import type { EvalService } from '../../services/eval.service';
import type { PromptAnalyzer } from '../../services/prompt-analyzer';
import type { AuditService } from '../../services/audit.service';
import type { ErrorExplainerService } from '../../services/error-explainer';
import type { ComparisonService } from '../../services/comparison.service';
import { newId } from '../../utils/id';

const templateSchema = z.object({
  name: z.string().min(1),
  variants: z
    .array(
      z.object({
        label: z.string().min(1),
        weight: z.number().min(0).default(1),
        messages: z
          .array(
            z.object({
              role: z.enum(['system', 'user', 'assistant', 'tool']),
              content: z.string(),
            }),
          )
          .min(1),
      }),
    )
    .min(1)
    // Weight-0 variants are paused, so at least one must be live or every render would 400.
    .refine(
      (variants) => variants.some((v) => v.weight > 0),
      'at least one variant needs a weight above 0',
    ),
});

const evalSchema = z.object({
  targets: z.array(z.object({ provider: z.string().min(1), model: z.string().min(1) })).min(1),
});

const analyzeSchema = z.object({ text: z.string().min(1) });

const compareSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(['system', 'user', 'assistant', 'tool']), content: z.string() }))
    .min(1),
  targets: z
    .array(
      z.object({
        provider: z.string().min(1),
        model: z.string().min(1),
        pricing: z
          .object({
            inputPer1kMicros: z.number().nonnegative(),
            outputPer1kMicros: z.number().nonnegative(),
            currency: z.string(),
          })
          .optional(),
      }),
    )
    .min(2)
    .max(6),
  samples: z.number().int().min(1).max(5).optional(),
  params: z
    .object({
      temperature: z.number().min(0).max(2).optional(),
      maxTokens: z.number().int().positive().optional(),
    })
    .optional(),
  summarize: z.boolean().optional(),
});

// Everything here is forwarded to a model, so cap it (stored error messages are ≤800 chars).
const shortText = z.string().max(200);
const explainSchema = z.object({
  provider: shortText.optional(),
  model: shortText.optional(),
  status: shortText.optional(),
  error: z
    .object({
      type: shortText.optional(),
      code: shortText.optional(),
      message: z.string().max(4000).optional(),
    })
    .nullable()
    .optional(),
});

const issuesOf = (error: z.ZodError): string =>
  error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');

/** Eval + compare make real provider calls on the gateway's keys, so they honour the key's allowlist. */
function assertProvidersAllowed(principal: AuthPrincipal, providers: string[]): void {
  const allowed = principal.allowedProviders;
  if (!allowed) return;
  const denied = [...new Set(providers)].filter((p) => !allowed.includes(p));
  if (denied.length > 0) {
    throw new ForbiddenError(
      `this API key is not allowed to use provider(s): ${denied.join(', ')}`,
    );
  }
}

export interface AiDeps {
  templates: PromptTemplateRepository;
  evalService: EvalService;
  scorecards: ScorecardRepository;
  analyzer: PromptAnalyzer;
  explainer: ErrorExplainerService;
  comparison: ComparisonService;
  auditService: AuditService;
}

export function aiController(deps: AiDeps) {
  const org = (res: Response) => (res.locals.principal as AuthPrincipal).organizationId;
  const principal = (res: Response) => res.locals.principal as AuthPrincipal;
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        res.json(await fn(req, res));
      } catch (err) {
        next(err);
      }
    };

  return {
    listTemplates: wrap((_req, res) => deps.templates.list(org(res))),

    createTemplate: wrap(async (req, res) => {
      const parsed = templateSchema.safeParse(req.body);
      if (!parsed.success)
        throw new InvalidRequestError(parsed.error.issues.map((i) => i.message).join('; '));
      const now = new Date();
      const template: PromptTemplate = {
        id: newId('tpl'),
        organizationId: org(res),
        name: parsed.data.name,
        variants: parsed.data.variants.map((v) => ({
          id: newId('var'),
          label: v.label,
          weight: v.weight,
          messages: v.messages,
        })),
        createdAt: now,
        updatedAt: now,
      };
      await deps.templates.insert(template);
      await deps.auditService.record(principal(res), 'prompt_template.created', {
        type: 'prompt_template',
        id: template.id,
      });
      return template;
    }),

    listScorecards: wrap((_req, res) => deps.scorecards.list(org(res), 50)),

    runEval: wrap(async (req, res) => {
      const parsed = evalSchema.safeParse(req.body);
      if (!parsed.success) throw new InvalidRequestError('targets: [{ provider, model }] required');
      assertProvidersAllowed(
        principal(res),
        parsed.data.targets.map((t) => t.provider),
      );
      const cards = await deps.evalService.run(org(res), parsed.data.targets);
      await deps.auditService.record(principal(res), 'eval.run', {
        type: 'eval',
        id: cards[0]?.runId ?? 'run',
      });
      return cards;
    }),

    analyze: wrap(async (req) => {
      const parsed = analyzeSchema.safeParse(req.body);
      if (!parsed.success) throw new InvalidRequestError('text is required');
      return deps.analyzer.analyze(parsed.data.text);
    }),

    explainError: wrap(async (req, res) => {
      const parsed = explainSchema.safeParse(req.body);
      if (!parsed.success) throw new InvalidRequestError(issuesOf(parsed.error));
      return deps.explainer.explain(parsed.data, principal(res).allowedProviders);
    }),

    compare: wrap(async (req, res) => {
      const parsed = compareSchema.safeParse(req.body);
      if (!parsed.success) throw new InvalidRequestError(issuesOf(parsed.error));
      assertProvidersAllowed(
        principal(res),
        parsed.data.targets.map((t) => t.provider),
      );
      const result = await deps.comparison.compare(parsed.data, principal(res).allowedProviders);
      await deps.auditService.record(principal(res), 'compare.run', {
        type: 'compare',
        id: parsed.data.targets.map((t) => `${t.provider}/${t.model}`).join(','),
      });
      return result;
    }),
  };
}
