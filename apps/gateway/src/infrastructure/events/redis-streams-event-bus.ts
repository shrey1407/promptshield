/**
 * Durable EventBus over Redis Streams. Publishers XADD to a single stream; a consumer group
 * lets multiple worker replicas share the load with at-least-once delivery. Handlers are
 * idempotent (see usage-recorder / aggregator), a crashing consumer's unacked entries are
 * re-delivered, and a handler that keeps failing dead-letters the entry. See
 * docs/09-event-flow.md and docs/16-edge-cases.md#events.
 */
import type Redis from 'ioredis';
import type { DomainEvent, EventBus, EventHandler, EventName, Logger } from '@promptshield/core';

const STREAM = 'promptshield:events';
const DLQ = 'promptshield:events:dlq';
const GROUP = 'workers';

export class RedisStreamsEventBus implements EventBus {
  private readonly handlers = new Map<EventName, EventHandler[]>();
  private consumer?: Redis;
  private running = false;

  constructor(
    private readonly pub: Redis,
    private readonly createConsumer: () => Redis,
    private readonly logger: Logger,
    private readonly consumerName: string,
  ) {}

  async publish(event: DomainEvent): Promise<void> {
    await this.pub.xadd(STREAM, '*', 'data', JSON.stringify(event));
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
      await this.consumer.xgroup('CREATE', STREAM, GROUP, '$', 'MKSTREAM');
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

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        const res = (await this.consumer!.call(
          'XREADGROUP',
          'GROUP',
          GROUP,
          this.consumerName,
          'COUNT',
          20,
          'BLOCK',
          5000,
          'STREAMS',
          STREAM,
          '>',
        )) as Array<[string, Array<[string, string[]]>]> | null;
        if (!res) continue;
        for (const [, entries] of res) {
          for (const [id, fields] of entries) {
            await this.dispatch(id, fieldValue(fields, 'data'));
          }
        }
      } catch (err) {
        if (this.running) this.logger.error({ err }, 'redis-streams consumer loop error');
      }
    }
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
      await this.consumer!.xack(STREAM, GROUP, id);
    } catch (err) {
      this.logger.error({ err, event: event.name, id }, 'event handler failed → dead-letter');
      await this.deadLetter(id, payload, 'handler_error');
    }
  }

  private async deadLetter(id: string, payload: string | null, reason: string): Promise<void> {
    try {
      await this.pub.xadd(DLQ, '*', 'data', payload ?? '', 'reason', reason, 'origId', id);
      await this.consumer!.xack(STREAM, GROUP, id);
    } catch (err) {
      this.logger.error({ err, id }, 'dead-letter failed');
    }
  }
}

function fieldValue(fields: string[], key: string): string | null {
  const idx = fields.indexOf(key);
  return idx >= 0 && idx + 1 < fields.length ? fields[idx + 1]! : null;
}
