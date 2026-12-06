import { describe, expect, it } from 'vitest';
import type { PromptTemplate, PromptVariant } from '@promptshield/core';
import { InMemoryPromptTemplateRepository } from '../infrastructure/prompts/prompt-template-repositories';
import { TemplateService } from './template.service';

const variant = (id: string, weight: number): PromptVariant => ({
  id,
  label: id.toUpperCase(),
  weight,
  messages: [{ role: 'user', content: `Hi {{name}} (${id})` }],
});

function template(variants: PromptVariant[] = [variant('a', 1), variant('b', 1)]): PromptTemplate {
  const now = new Date();
  return {
    id: 't1',
    organizationId: 'org',
    name: 'greeting',
    variants,
    createdAt: now,
    updatedAt: now,
  };
}

async function service(variants?: PromptVariant[], random?: () => number) {
  const repo = new InMemoryPromptTemplateRepository();
  await repo.insert(template(variants));
  return new TemplateService(repo, random);
}

/** A deterministic [0, 1) sequence for the non-sticky path. */
const sequence = (...values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length]!;
};

describe('TemplateService (prompt versioning + A/B)', () => {
  it('interpolates variables', async () => {
    const svc = await service();
    const r = await svc.render('org', 't1', { name: 'Sam' }, 'user1');
    expect(r.messages[0]!.content).toContain('Sam');
    expect(r.messages[0]!.content).not.toContain('{{name}}');
  });

  it('is sticky per end user: the same user always gets the same variant', async () => {
    const svc = await service();
    const r1 = await svc.render('org', 't1', { name: 'Sam' }, 'user7');
    const r2 = await svc.render('org', 't1', { name: 'Sam' }, 'user7');
    expect(r2.variantId).toBe(r1.variantId);
  });

  it('spreads different end users across variants', async () => {
    const svc = await service();
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1)
      seen.add((await svc.render('org', 't1', {}, `user${i}`)).variantId);
    expect(seen.size).toBe(2);
  });

  it('assigns per request when there is no end-user id (no stickiness)', async () => {
    const svc = await service(undefined, sequence(0.1, 0.9)); // a < 0.5 ≤ b
    const first = await svc.render('org', 't1', {});
    const second = await svc.render('org', 't1', {});
    expect([first.variantId, second.variantId]).toEqual(['a', 'b']);
  });

  it('never selects a weight-0 variant (it used to be coerced to weight 1)', async () => {
    const svc = await service([variant('a', 0), variant('b', 1)], sequence(0, 0.3, 0.6, 0.999));
    for (let i = 0; i < 4; i += 1) expect((await svc.render('org', 't1', {})).variantId).toBe('b');
    for (let i = 0; i < 20; i += 1)
      expect((await svc.render('org', 't1', {}, `user${i}`)).variantId).toBe('b');
  });

  it('rejects a template whose variants are all switched off', async () => {
    const svc = await service([variant('a', 0), variant('b', 0)]);
    await expect(svc.render('org', 't1', {})).rejects.toThrow(/no active variants/);
  });

  it('rejects an unknown template', async () => {
    const svc = await service();
    await expect(svc.render('org', 'nope', {}, 'k')).rejects.toThrow();
  });
});
