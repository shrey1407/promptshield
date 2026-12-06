/**
 * PromptOptimizer — deterministic prompt compression (whitespace, duplicate-line, trailing
 * space) applied before forwarding when a request opts in (`params.optimize`). Model-based
 * rewrite is a drop-in variant behind the same interface. See docs/15-development-plan.md (P6.1).
 */
import type { ChatMessage } from '@promptshield/core';

export interface OptimizeResult {
  messages: ChatMessage[];
  tokensSaved: number;
}

const estTokens = (s: string): number => Math.ceil(s.length / 4);

function compress(text: string): string {
  const lines = text
    .replace(/[ \t]+/g, ' ') // collapse runs of spaces/tabs
    .replace(/ +\n/g, '\n') // trailing spaces
    .split('\n');
  const deduped: string[] = [];
  for (const line of lines) {
    if (deduped.length > 0 && deduped[deduped.length - 1] === line && line.trim() === '') continue;
    deduped.push(line);
  }
  return deduped
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class PromptOptimizer {
  optimize(messages: ChatMessage[]): OptimizeResult {
    const before = messages.reduce((n, m) => n + estTokens(m.content), 0);
    const out = messages.map((m) => ({ ...m, content: compress(m.content) }));
    const after = out.reduce((n, m) => n + estTokens(m.content), 0);
    return { messages: out, tokensSaved: Math.max(0, before - after) };
  }
}
