/**
 * One behavioural contract for both alert repositories. The in-memory one always runs; the Mongo
 * one runs when MONGO_TEST_URL points at a throwaway server (it creates and drops its own database):
 *   docker run -d --rm --name ps-mongo-test -p 27117:27017 mongo:7
 *   MONGO_TEST_URL=mongodb://localhost:27117 pnpm vitest run alert-repositories
 */
import { MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AlertInput, type AlertRepository, SYSTEM_ORGANIZATION_ID } from '@promptshield/core';
import {
  InMemoryAlertRepository,
  MongoAlertRepository,
  recurrenceUpdate,
} from './alert-repositories';

const input = (organizationId: string, dedupeKey: string, message = dedupeKey): AlertInput => ({
  organizationId,
  type: 'test',
  severity: 'warning',
  message,
  context: { source: dedupeKey },
  dedupeKey,
});

/** Distinct lastSeenAt timestamps without faking timers (which would stall the Mongo driver). */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

function alertRepositoryContract(make: () => Promise<AlertRepository>) {
  it("lists an org's own alerts plus gateway-wide ones, newest first — never another org's", async () => {
    const repo = await make();
    await repo.record(input('org_a', 'own-older'), 300);
    await tick();
    await repo.record(input(SYSTEM_ORGANIZATION_ID, 'health:openai'), 300);
    await tick();
    await repo.record(input('org_b', 'someone-else'), 300);
    await tick();
    await repo.record(input('org_a', 'own-newer'), 300);

    const listed = await repo.list('org_a', 10);
    expect(listed.map((a) => a.dedupeKey)).toEqual(['own-newer', 'health:openai', 'own-older']);
  });

  it("can't acknowledge or resolve another org's alert, but can a gateway-wide one", async () => {
    const repo = await make();
    const { alert: theirs } = await repo.record(input('org_b', 'theirs'), 300);
    const { alert: global } = await repo.record(
      input(SYSTEM_ORGANIZATION_ID, 'low-credits:deepseek'),
      300,
    );

    expect(await repo.setStatus('org_a', theirs.id, 'resolved')).toBeNull();
    expect((await repo.list('org_b', 10)).find((a) => a.id === theirs.id)?.status).toBe('firing');
    expect(await repo.setStatus('org_a', global.id, 'acknowledged')).toMatchObject({
      status: 'acknowledged',
    });
  });

  it('dedupes per organization, matching the unique index (organizationId, dedupeKey)', async () => {
    const repo = await make();
    const a = await repo.record(input('org_a', 'failures:openai'), 300);
    const b = await repo.record(input('org_b', 'failures:openai'), 300);
    expect(b.fired).toBe(true);
    expect(b.alert.id).not.toBe(a.alert.id);
    expect(b.alert.organizationId).toBe('org_b');

    const again = await repo.record(input('org_a', 'failures:openai'), 300);
    expect(again).toMatchObject({ fired: false, alert: { id: a.alert.id, count: 2 } });
  });

  it('keeps an acknowledged alert acknowledged when it recurs, refreshing count and details', async () => {
    const repo = await make();
    const { alert } = await repo.record(input('org_a', 'ratelimit:key_1', 'first'), 300);
    const firstSeen = new Date(alert.lastSeenAt).getTime();
    await repo.setStatus('org_a', alert.id, 'acknowledged');
    await tick();

    const recurred = await repo.record(input('org_a', 'ratelimit:key_1', 'second'), 300);
    expect(recurred.fired).toBe(false); // inside the throttle window
    expect(recurred.alert).toMatchObject({
      id: alert.id,
      status: 'acknowledged',
      count: 2,
      message: 'second',
    });
    expect(new Date(recurred.alert.lastSeenAt).getTime()).toBeGreaterThan(firstSeen);
  });

  it('re-opens a resolved alert that recurs and notifies, even inside the throttle window', async () => {
    const repo = await make();
    const { alert } = await repo.record(input('org_a', 'health:groq'), 300);
    await repo.setStatus('org_a', alert.id, 'resolved');

    const recurred = await repo.record(input('org_a', 'health:groq'), 300);
    expect(recurred.fired).toBe(true);
    expect(recurred.alert).toMatchObject({
      id: alert.id,
      status: 'firing',
      resolvedAt: null,
      count: 2,
    });
  });

  it("stores a message starting with '$' verbatim", async () => {
    const repo = await make();
    await repo.record(input('org_a', 'budget:1', 'first'), 300);
    const recurred = await repo.record(input('org_a', 'budget:1', '$12.00 of $10.00 spent'), 300);
    expect(recurred.alert.message).toBe('$12.00 of $10.00 spent');
  });
}

describe('InMemoryAlertRepository', () => {
  alertRepositoryContract(async () => new InMemoryAlertRepository());
});

const mongoUrl = process.env.MONGO_TEST_URL;

describe.skipIf(!mongoUrl)('MongoAlertRepository (integration, needs MONGO_TEST_URL)', () => {
  let client: MongoClient;
  let db: Db;

  beforeAll(async () => {
    client = await MongoClient.connect(mongoUrl!);
    db = client.db(`promptshield_alerts_test_${process.pid}`);
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  alertRepositoryContract(async () => {
    await db.collection('alerts').deleteMany({});
    const repo = new MongoAlertRepository(db);
    await repo.ensureIndexes();
    return repo;
  });
});

describe('recurrenceUpdate (the Mongo pipeline)', () => {
  const [stage] = recurrenceUpdate(input('org_a', 'k', '$where'), new Date('2026-01-01T00:00:00Z'));
  const set = (stage as { $set: Record<string, unknown> }).$set;
  const wasResolved = { $eq: ['$status', 'resolved'] };

  it('re-opens only a resolved alert; any other status is kept', () => {
    expect(set.status).toEqual({ $cond: [wasResolved, 'firing', '$status'] });
    expect(set.resolvedAt).toEqual({ $cond: [wasResolved, null, '$resolvedAt'] });
  });

  it('bumps the count and treats caller values as literals', () => {
    expect(set.count).toEqual({ $add: ['$count', 1] });
    expect(set.message).toEqual({ $literal: '$where' });
    expect(set.context).toEqual({ $literal: { source: 'k' } });
  });
});
