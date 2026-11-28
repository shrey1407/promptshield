/**
 * In-process EventBus (MVP). Decouples side-effects from the hot path. Handlers run async
 * and their errors are isolated so one bad subscriber can't break publishing or the request.
 * Phase 4 replaces this with durable Redis Streams (docs/09-event-flow.md).
 */
import type { DomainEvent, EventBus, EventHandler, EventName, Logger } from '@promptshield/core';

export class InMemoryEventBus implements EventBus {
  private readonly handlers = new Map<EventName, EventHandler[]>();

  constructor(private readonly logger: Logger) {}

  subscribe(name: EventName, handler: EventHandler): void {
    const list = this.handlers.get(name) ?? [];
    list.push(handler);
    this.handlers.set(name, list);
  }

  async publish(event: DomainEvent): Promise<void> {
    const list = this.handlers.get(event.name);
    if (!list?.length) return;
    // Fire-and-forget; never block or fail the caller on a subscriber error.
    for (const handler of list) {
      Promise.resolve()
        .then(() => handler(event))
        .catch((err) => {
          this.logger.error(
            { err, event: event.name, correlationId: event.correlationId },
            'event handler failed',
          );
        });
    }
  }
}
