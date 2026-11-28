import { describe, expect, it } from 'vitest';
import { PromptOptimizer } from './prompt-optimizer';

describe('PromptOptimizer', () => {
  const opt = new PromptOptimizer();

  it('collapses whitespace and blank lines and reports tokens saved', () => {
    const r = opt.optimize([{ role: 'user', content: 'hello     world\n\n\n\nfoo   bar   ' }]);
    expect(r.messages[0]!.content).toBe('hello world\n\nfoo bar');
    expect(r.tokensSaved).toBeGreaterThan(0);
  });

  it('leaves already-tight prompts unchanged (no negative savings)', () => {
    const r = opt.optimize([{ role: 'user', content: 'tight prompt' }]);
    expect(r.messages[0]!.content).toBe('tight prompt');
    expect(r.tokensSaved).toBe(0);
  });
});
