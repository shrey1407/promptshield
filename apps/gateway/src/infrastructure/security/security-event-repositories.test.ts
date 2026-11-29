import { describe, expect, it } from 'vitest';
import type { SecurityEvent, SecurityFeedback } from '@promptshield/core';
import { InMemorySecurityEventRepository } from './security-event-repositories';

const event: SecurityEvent = {
  id: 'sev_1',
  correlationId: 'corr_1',
  organizationId: 'org_1',
  projectId: 'proj_1',
  apiKeyId: 'key_1',
  userId: 'user_1',
  provider: 'mock',
  model: 'mock-1',
  action: 'redact',
  severity: 'medium',
  categories: [{ category: 'email', count: 1 }],
  fusedScore: 0.7,
  topCategory: 'email',
  createdAt: new Date(),
};

const vote = (userId: string, label: SecurityFeedback['label']): SecurityFeedback => ({
  userId,
  label,
  createdAt: new Date(),
});

describe('InMemorySecurityEventRepository.addFeedback — one vote per user per event', () => {
  it("records a user's first label and refuses any repeat, whatever the label", async () => {
    const repo = new InMemorySecurityEventRepository();
    await repo.insert({ ...event });

    expect(await repo.addFeedback('org_1', 'sev_1', vote('user_a', 'fp'))).toBe(true);
    expect(await repo.addFeedback('org_1', 'sev_1', vote('user_a', 'fp'))).toBe(false);
    expect(await repo.addFeedback('org_1', 'sev_1', vote('user_a', 'tp'))).toBe(false);
    expect(await repo.addFeedback('org_1', 'sev_1', vote('user_b', 'tp'))).toBe(true);

    const stored = await repo.findById('org_1', 'sev_1');
    expect(stored?.feedback?.map((f) => [f.userId, f.label])).toEqual([
      ['user_a', 'fp'],
      ['user_b', 'tp'],
    ]);
  });

  it("can't label another org's event", async () => {
    const repo = new InMemorySecurityEventRepository();
    await repo.insert({ ...event });
    expect(await repo.addFeedback('org_2', 'sev_1', vote('user_a', 'fp'))).toBe(false);
    expect((await repo.findById('org_1', 'sev_1'))?.feedback).toBeUndefined();
  });
});
