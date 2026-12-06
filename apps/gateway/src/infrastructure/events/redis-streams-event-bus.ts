/**
 * Durable EventBus over Redis Streams. Publishers XADD to a single stream; a consumer group
 * lets multiple worker replicas share the load with at-least-once delivery. Handlers are
 * idempotent (see usage-recorder / aggregator), and a handler that fails dead-letters its entry.
 * An entry whose consumer died before acking it stays in the group's pending list; every consumer
 * periodically XAUTOCLAIMs entries idle longer than `claimIdleMs` and processes them, so a crashed
 * worker's events are redelivered instead of stranded. See docs/09-event-flow.md and
 * docs/16-edge-cases.md §events.
 */
import type Redis from 'ioredis';
import type { DomainEvent, EventBus, EventHandler, EventName, Logger } from '@promptshield/core';

export const EVENT_STREAM = 'promptshield:events';
export const DEAD_LETTER_STREAM = 'promptshield:events:dlq';
export const CONSUMER_GROUP = 'workers';

const READ_BLOCK_MS = 5_000;
const CLAIM_BATCH = 100;
const ERROR_BACKOFF_MS = 1_000;

export interface RedisStreamsOptions {
  /** Reclaim entries left unacked this long — long enough that their consumer must be gone. */
  claimIdleMs?: number;
  /** How often to sweep the pending list for such entries. */
  claimIntervalMs?: number;
}

type StreamEntry = [id: string, fields: string[] | null];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class RedisStreamsEventBus implements EventBus {
  private readonly handlers = new Map<EventName, EventHandler[]>();
  private readonly claimIdleMs: number;
  private readonly claimIntervalMs: number;
  private consumer?: Redis;
  private running = false;

  constructor(
    private readonly pub: Redis,
    private readonly createConsumer: () => Redis,
    private readonly logger: Logger,
    private readonly consumerName: string,
    options: RedisStreamsOptions = {},
  ) {
    this.claimIdleMs = options.claimIdleMs ?? 60_000;
    this.claimIntervalMs = options.claimIntervalMs ?? 30_000;
  }

  async publish(event: DomainEvent): Promise<void> {
    await this.pub.xadd(EVENT_STREAM, '*', 'data', JSON.stringify(event));
  }

  subscribe(name: EventName, handler: EventHandler): void {
    const list = this.handlers.get(name) ?? [];
    list.push(handler);
    this.handlers.set(name, list);
  }

  /** Begin consuming. Call only in worker/all roles. Idempotent. */
  async startConsumer(): Promise<void> {
    if (this.running) return;
    this.consumer = this.createConsumer();
    try {
      await this.consumer.xgroup('CREATE', EVENT_STREAM, CONSUMER_GROUP, '$', 'MKSTREAM');
    } catch (err) {
      if (!String((err as Error).message).includes('BUSYGROUP')) throw err;
    }
    this.running = true;
    void this.loop();
    this.logger.info({ consumer: this.consumerName }, 'redis-streams consumer started');
  }

  async stop(): Promise<void> {
    this.running = false;
    this.consumer?.disconnect();
  }

  /**
   * One loop does both jobs, so reclaimed and fresh entries never dispatch concurrently: sweep for
   * stale entries when due, then block for new ones (never longer than the sweep interval).
   */
  private async loop(): Promise<void> {
    let nextClaimAt = 0;
    while (this.running) {
      try {
        if (Date.now() >= nextClaimAt) {
          // Schedule the next sweep first and isolate its failure: a sweep that keeps failing
          // (e.g. XAUTOCLAIM needs Redis ≥ 6.2) must never stop fresh entries from being read.
          nextClaimAt = Date.now() + this.claimIntervalMs;
          try {
            await this.claimStale();
          } catch (err) {
            if (!this.running) break;
            this.logger.error(
              { err },
              'redis-streams stale-entry sweep failed; continuing with new entries',
            );
          }
        }
        const res = (await this.consumer!.call(
          'XREADGROUP',
          'GROUP',
          CONSUMER_GROUP,
          this.consumerName,
          'COUNT',
          20,
          'BLOCK',
          Math.min(READ_BLOCK_MS, this.claimIntervalMs),
          'STREAMS',
          EVENT_STREAM,
          '>',
        )) as Array<[string, StreamEntry[]]> | null;
        if (!res) continue;
        for (const [, entries] of res) {
          for (const [id, fields] of entries) {
            await this.dispatch(id, fieldValue(fields, 'data'));
          }
        }
      } catch (err) {
        if (!this.running) break;
        this.logger.error({ err }, 'redis-streams consumer loop error');
        await sleep(ERROR_BACKOFF_MS); // don't spin while Redis is unreachable
      }
    }
  }

  /** Take over entries another consumer read but never acked, and process them like new ones. */
  private async claimStale(): Promise<void> {
    let cursor = '0-0';
    do {
      const [next, entries] = (await this.consumer!.xautoclaim(
        EVENT_STREAM,
        CONSUMER_GROUP,
        this.consumerName,
        this.claimIdleMs,
        cursor,
        'COUNT',
        CLAIM_BATCH,
      )) as [string, Array<StreamEntry | null>];
      for (const entry of entries) {
        if (!entry) continue;
        const [id, fields] = entry;
        // Redis < 7 reports entries trimmed from the stream with no fields: just clear them.
        if (fields) await this.dispatch(id, fieldValue(fields, 'data'));
        else await this.consumer!.xack(EVENT_STREAM, CONSUMER_GROUP, id);
      }
      cursor = next;
    } while (cursor !== '0-0' && this.running);
  }

  private async dispatch(id: string, payload: string | null): Promise<void> {
    let event: DomainEvent;
    try {
      event = JSON.parse(payload ?? '') as DomainEvent;
    } catch {
      await this.deadLetter(id, payload, 'parse_error');
      return;
    }
    const list = this.handlers.get(event.name) ?? [];
    try {
      await Promise.all(list.map((h) => h(event)));
      await this.consumer!.xack(EVENT_STREAM, CONSUMER_GROUP, id);
    } catch (err) {
      this.logger.error({ err, event: event.name, id }, 'event handler failed → dead-letter');
      await this.deadLetter(id, payload, 'handler_error');
    }
  }

  private async deadLetter(id: string, payload: string | null, reason: string): Promise<void> {
    try {
      await this.pub.xadd(
        DEAD_LETTER_STREAM,
        '*',
        'data',
        payload ?? '',
        'reason',
        reason,
        'origId',
        id,
      );
      await this.consumer!.xack(EVENT_STREAM, CONSUMER_GROUP, id);
    } catch (err) {
      this.logger.error({ err, id }, 'dead-letter failed');
    }
  }
}

function fieldValue(fields: string[] | null, key: string): string | null {
  if (!fields) return null;
  const idx = fields.indexOf(key);
  return idx >= 0 && idx + 1 < fields.length ? fields[idx + 1]! : null;
}
