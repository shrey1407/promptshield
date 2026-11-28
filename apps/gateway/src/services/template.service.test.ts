import { describe, expect, it } from 'vitest';
import type { PromptTemplate } from '@promptshield/core';
import { InMemoryPromptTemplateRepository } from '../infrastructure/prompts/prompt-template-repositories';
import { TemplateService } from './template.service';

function template(): PromptTemplate {
  const now = new Date();
  return {
    id: 't1',
    organizationId: 'org',
    name: 'greeting',
    variants: [
      { id: 'a', label: 'A', weight: 1, messages: [{ role: 'user', content: 'Hi {{name}} (A)' }] },
      { id: 'b', label: 'B', weight: 1, messages: [{ role: 'user', content: 'Hello {{name}} (B)' }] },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

async function service() {
  const repo = new InMemoryPromptTemplateRepository();
  await repo.insert(template());
  return new TemplateService(repo);
}

describe('TemplateService (prompt versioning + A/B)', () => {
  it('interpolates variables', async () => {
    const svc = await service();
    const r = await svc.render('org', 't1', { name: 'Sam' }, 'user1:t1');
    expect(r.messages[0]!.content).toContain('Sam');
    expect(r.messages[0]!.content).not.toContain('{{name}}');
  });

  it('is sticky: the same key always gets the same variant', async () => {
    const svc = await service();
    const r1 = await svc.render('org', 't1', { name: 'Sam' }, 'user7:t1');
    const r2 = await svc.render('org', 't1', { name: 'Sam' }, 'user7:t1');
    expect(r2.variantId).toBe(r1.variantId);
  });

  it('spreads different keys across variants', async () => {
    const svc = await service();
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const r = await svc.render('org', 't1', {}, `user${i}:t1`);
      seen.add(r.variantId);
    }
    expect(seen.size).toBe(2); // both variants used across many users
  });

  it('rejects an unknown template', async () => {
    const svc = await service();
    await expect(svc.render('org', 'nope', {}, 'k')).rejects.toThrow();
  });
});
