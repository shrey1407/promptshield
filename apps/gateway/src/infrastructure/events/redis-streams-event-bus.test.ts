/**
 * Integration test against a real Redis. Skipped unless REDIS_TEST_URL points at a throwaway
 * instance — it FLUSHDBs that database. For example:
 *   docker run -d --rm --name ps-redis-test -p 16379:6379 redis:7-alpine
 *   REDIS_TEST_URL=redis://localhost:16379/15 pnpm vitest run redis-streams
 */
import Redis from 'ioredis';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DomainEvent, type EventHandler, type Logger, makeEvent } from '@promptshield/core';
import {
  CONSUMER_GROUP,
  DEAD_LETTER_STREAM,
  EVENT_STREAM,
  RedisStreamsEventBus,
} from './redis-streams-event-bus';

const url = process.env.REDIS_TEST_URL;
const silent: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

const event = (n: number): DomainEvent =>
  makeEvent('audit.action', 'org_1', { n }, Date.now(), `corr_${n}`);

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.skipIf(!url)('RedisStreamsEventBus (integration, needs REDIS_TEST_URL)', () => {
  const clients: Redis[] = [];
  const buses: RedisStreamsEventBus[] = [];
  let admin: Redis;

  const connect = (): Redis => {
    const client = new Redis(url!);
    clients.push(client);
    return client;
  };

  /** A worker whose stale-entry sweep runs fast enough for a test to observe. */
  const startWorker = async (
    name: string,
    handler: EventHandler,
  ): Promise<RedisStreamsEventBus> => {
    const bus = new RedisStreamsEventBus(connect(), connect, silent, name, {
      claimIdleMs: 100,
      claimIntervalMs: 50,
    });
    bus.subscribe('audit.action', handler);
    await bus.startConsumer();
    buses.push(bus);
    return bus;
  };

  const pending = async (): Promise<number> =>
    ((await admin.xpending(EVENT_STREAM, CONSUMER_GROUP)) as [number])[0];

  beforeEach(async () => {
    admin = connect();
    await admin.flushdb();
  });

  afterEach(async () => {
    for (const bus of buses.splice(0)) await bus.stop();
    for (const client of clients.splice(0)) client.disconnect();
  });

  it('delivers a published event and acks it', async () => {
    const seen: DomainEvent[] = [];
    const bus = await startWorker('worker-a', (e) => void seen.push(e));
    await bus.publish(event(1));
    await waitFor(() => seen.length === 1);
    await waitFor(async () => (await pending()) === 0);
    expect(seen[0]).toMatchObject({ name: 'audit.action', correlationId: 'corr_1' });
  });

  it('reclaims and processes an entry a crashed consumer read but never acked', async () => {
    await admin.xgroup('CREATE', EVENT_STREAM, CONSUMER_GROUP, '$', 'MKSTREAM');
    await admin.xadd(EVENT_STREAM, '*', 'data', JSON.stringify(event(7)));
    // This consumer takes delivery, then "crashes": the entry stays pending under its name.
    await admin.xreadgroup(
      'GROUP',
      CONSUMER_GROUP,
      'crashed-worker',
      'COUNT',
      10,
      'STREAMS',
      EVENT_STREAM,
      '>',
    );
    expect(await pending()).toBe(1);

    const seen: DomainEvent[] = [];
    await startWorker('survivor', (e) => void seen.push(e));
    await waitFor(() => seen.length === 1);
    expect(seen[0]?.correlationId).toBe('corr_7');
    await waitFor(async () => (await pending()) === 0);
  });

  it('dead-letters an entry whose handler fails, and acks the original', async () => {
    const bus = await startWorker('worker-b', () => {
      throw new Error('handler exploded');
    });
    await bus.publish(event(3));
    await waitFor(async () => (await admin.xlen(DEAD_LETTER_STREAM)) === 1);
    await waitFor(async () => (await pending()) === 0);
  });
});
