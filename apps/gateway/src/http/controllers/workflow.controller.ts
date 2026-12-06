import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  type AuthPrincipal,
  costToDecimal,
  ForbiddenError,
  InvalidRequestError,
} from '@promptshield/core';
import type { WorkflowService } from '../../services/workflow.service';

const workflowSchema = z.object({
  steps: z
    .array(
      z.object({
        provider: z.string().min(1).optional(),
        model: z.string().min(1),
        prompt: z.string().min(1),
      }),
    )
    .min(1)
    .max(10),
});

/** POST /v1/workflows/run — sequential multi-step chat orchestration. */
export function workflowController(workflow: WorkflowService) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = workflowSchema.safeParse(req.body);
      if (!parsed.success)
        throw new InvalidRequestError('steps: [{ model, prompt }] required (max 10)');

      const principal = res.locals.principal as AuthPrincipal;
      if (!principal.scopes.includes('chat'))
        throw new ForbiddenError("api key lacks 'chat' scope");

      const results = await workflow.run(
        principal,
        parsed.data.steps,
        res.locals.correlationId as string,
      );
      const totalCostMicros = results.reduce((s, r) => s + r.cost.amountMicros, 0);

      res.json({
        id: res.locals.correlationId,
        steps: results.map((r) => ({
          step: r.step,
          provider: r.provider,
          model: r.model,
          output: r.output,
          usage: { total_tokens: r.usage.totalTokens },
          cost: { amount: costToDecimal(r.cost), currency: r.cost.currency },
        })),
        total_cost: { amount: totalCostMicros / 1_000_000, currency: 'USD' },
      });
    } catch (err) {
      next(err);
    }
  };
}
