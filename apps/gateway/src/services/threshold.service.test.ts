import { describe, expect, it } from 'vitest';
import { InMemoryThresholdRepository } from '../infrastructure/security/threshold-repositories';
import { ThresholdService } from './threshold.service';

const ORG = 'org_1';
const DEFAULT = 0.5;
// warmup=1 so a single label is "in force" for the assertions that check effect.
const svc = () => new ThresholdService(new InMemoryThresholdRepository(), 0.5, 1);

describe('ThresholdService (adaptive redact thresholds)', () => {
  it('cold start: unknown category returns the static default', async () => {
    const s = svc();
    const at = await s.redactThresholdFor(ORG, DEFAULT);
    expect(at('national_id')).toBe(DEFAULT);
  });

  it('a false positive raises the threshold (redact less next time)', async () => {
    const s = svc();
    // We redacted a legit region scoring 0.6 → raise the bar above 0.5.
    const learned = await s.recordFeedback(ORG, 'national_id', 0.6, 'fp', DEFAULT);
    expect(learned.value).toBeGreaterThan(DEFAULT);
    const at = await s.redactThresholdFor(ORG, DEFAULT);
    expect(at('national_id')).toBeGreaterThan(DEFAULT);
  });

  it('a barely-caught true positive lowers the threshold (stay sensitive)', async () => {
    const s = svc();
    // Real hit scoring 0.505 — only just over 0.5 → nudge down to keep margin.
    const learned = await s.recordFeedback(ORG, 'national_id', 0.505, 'tp', DEFAULT);
    expect(learned.value).toBeLessThan(DEFAULT);
  });

  it('a comfortably-caught true positive does not move the threshold', async () => {
    const s = svc();
    const learned = await s.recordFeedback(ORG, 'national_id', 0.95, 'tp', DEFAULT);
    expect(learned.value).toBe(DEFAULT);
  });

  it('repeated false positives never push a high-risk category past its precision floor', async () => {
    const s = svc();
    let last = DEFAULT;
    for (let i = 0; i < 50; i += 1) {
      last = (await s.recordFeedback(ORG, 'api_key', 0.99, 'fp', DEFAULT)).value;
    }
    // api_key ceiling is 0.55 — it can never learn to ignore a strong key signal (regex conf 0.85).
    expect(last).toBeLessThanOrEqual(0.55);
  });

  it('a noisy low-harm category may drift higher to shed false positives', async () => {
    const s = svc();
    let last = DEFAULT;
    for (let i = 0; i < 50; i += 1) {
      last = (await s.recordFeedback(ORG, 'ip_address', 0.99, 'fp', DEFAULT)).value;
    }
    expect(last).toBeGreaterThan(0.55); // default ceiling is 0.9
    expect(last).toBeLessThanOrEqual(0.9);
  });

  it('warmup: the learned value is not applied until enough labels accumulate', async () => {
    const repo = new InMemoryThresholdRepository();
    const s = new ThresholdService(repo, 0.5, 3); // warmup = 3
    await s.recordFeedback(ORG, 'national_id', 0.6, 'fp', DEFAULT); // 1 label
    let at = await s.redactThresholdFor(ORG, DEFAULT);
    expect(at('national_id')).toBe(DEFAULT); // still default — below warmup
    await s.recordFeedback(ORG, 'national_id', 0.6, 'fp', DEFAULT); // 2
    await s.recordFeedback(ORG, 'national_id', 0.6, 'fp', DEFAULT); // 3 → in force
    at = await s.redactThresholdFor(ORG, DEFAULT);
    expect(at('national_id')).toBeGreaterThan(DEFAULT);
  });

  it('reset reverts a category to the static default', async () => {
    const s = svc();
    await s.recordFeedback(ORG, 'national_id', 0.6, 'fp', DEFAULT);
    await s.reset(ORG, 'national_id');
    const at = await s.redactThresholdFor(ORG, DEFAULT);
    expect(at('national_id')).toBe(DEFAULT);
    expect(await s.view(ORG, DEFAULT)).toHaveLength(0);
  });

  it('thresholds are isolated per organization', async () => {
    const s = svc();
    await s.recordFeedback('org_a', 'national_id', 0.6, 'fp', DEFAULT);
    const aFn = await s.redactThresholdFor('org_a', DEFAULT);
    const bFn = await s.redactThresholdFor('org_b', DEFAULT);
    expect(aFn('national_id')).toBeGreaterThan(DEFAULT);
    expect(bFn('national_id')).toBe(DEFAULT);
  });
});
