/**
 * WorkflowService — sequential multi-step orchestration. Each step is a chat call whose
 * `{{previous}}` placeholder is filled with the prior step's output, so chains thread context.
 * Steps run through ChatService, so routing, budget, cache, and metering apply per step.
 * See docs/15-development-plan.md (P6.6).
 */
import {
  type AuthPrincipal,
  type Clock,
  type Cost,
  type RequestContext,
  type TokenUsage,
  systemClock,
} from '@promptshield/core';
import type { ChatService } from './chat.service';

export interface WorkflowStep {
  provider?: string;
  model: string;
  /** Prompt text; may contain {{previous}} to reference the prior step's output. */
  prompt: string;
}

export interface WorkflowStepResult {
  step: number;
  provider: string;
  model: string;
  output: string;
  usage: TokenUsage;
  cost: Cost;
}

export class WorkflowService {
  constructor(
    private readonly chat: ChatService,
    private readonly defaultProvider: string,
    private readonly clock: Clock = systemClock,
  ) {}

  async run(
    principal: AuthPrincipal,
    steps: WorkflowStep[],
    correlationBase: string,
  ): Promise<WorkflowStepResult[]> {
    const results: WorkflowStepResult[] = [];
    let previous = '';

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i]!;
      // A replacer function, not a string: model output containing `$&`, `$$` or `$1` must be
      // inserted literally, not interpreted as replacement patterns.
      const content = step.prompt.replace(/\{\{\s*previous\s*\}\}/g, () => previous);
      const provider = step.provider ?? this.defaultProvider;
      const ctx: RequestContext = {
        correlationId: `${correlationBase}-s${i}`,
        receivedAt: this.clock.now().getTime(),
        principal,
        request: {
          provider,
          model: step.model,
          messages: [{ role: 'user', content }],
          params: { temperature: 0 },
        },
        flags: {},
      };
      const res = await this.chat.handle(ctx);
      previous = res.response.message.content;
      results.push({
        step: i,
        provider: ctx.request.provider,
        model: ctx.request.model,
        output: previous,
        usage: res.usage,
        cost: res.cost,
      });
    }
    return results;
  }
}
