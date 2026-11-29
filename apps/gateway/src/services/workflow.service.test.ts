import { describe, expect, it } from 'vitest';
import type { AuthPrincipal, RequestContext } from '@promptshield/core';
import type { ChatResult, ChatService } from './chat.service';
import { WorkflowService } from './workflow.service';

const principal: AuthPrincipal = {
  organizationId: 'org',
  projectId: 'proj',
  apiKeyId: 'key',
  userId: 'user',
  role: 'owner',
  scopes: ['chat'],
  allowedProviders: null,
};

/** A ChatService stand-in that records each step's prompt and answers with a scripted output. */
function scriptedChat(outputs: string[]) {
  const prompts: string[] = [];
  const chat = {
    async handle(ctx: RequestContext): Promise<ChatResult> {
      prompts.push(ctx.request.messages[0]!.content);
      const content = outputs[prompts.length - 1] ?? '';
      const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };
      return {
        response: { message: { role: 'assistant', content }, usage, finishReason: 'stop' },
        cacheHit: false,
        usage,
        cost: { amountMicros: 0, currency: 'USD' },
        latencyMs: 1,
      };
    },
  };
  return { chat: chat as unknown as ChatService, prompts };
}

describe('WorkflowService', () => {
  it('threads {{previous}} into the next step', async () => {
    const { chat, prompts } = scriptedChat(['Paris', 'done']);
    await new WorkflowService(chat, 'mock').run(
      principal,
      [
        { model: 'mock-1', prompt: 'Capital of France?' },
        { model: 'mock-1', prompt: 'Translate: {{ previous }}' },
      ],
      'wf',
    );
    expect(prompts[1]).toBe('Translate: Paris');
  });

  it('inserts model output literally — `$&`, `$$` and `$1` are not replacement patterns', async () => {
    const output = 'cost is $$5, match $& and group $1';
    const { chat, prompts } = scriptedChat([output, 'ok']);
    await new WorkflowService(chat, 'mock').run(
      principal,
      [
        { model: 'mock-1', prompt: 'step one' },
        { model: 'mock-1', prompt: 'Summarize: {{previous}}' },
      ],
      'wf',
    );
    expect(prompts[1]).toBe(`Summarize: ${output}`);
  });
});
