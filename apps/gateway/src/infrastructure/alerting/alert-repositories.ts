/**
 * Alert persistence. Both backends share one recurrence rule: a repeat occurrence bumps count +
 * lastSeen and refreshes the details; an acknowledged alert stays acknowledged (someone is on it),
 * while a resolved one re-opens as firing and notifies again, throttle or not (it's news).
 */
import type { Collection, Db, Document } from 'mongodb';
import {
  type Alert,
  type AlertInput,
  type AlertRepository,
  type AlertStatus,
  SYSTEM_ORGANIZATION_ID,
} from '@promptshield/core';
import { newId } from '../../utils/id';

type Recorded = { alert: Alert; fired: boolean };

/** An org sees its own alerts plus gateway-wide ones (provider health, low credits). */
const isVisibleTo = (alert: Alert, organizationId: string): boolean =>
  alert.organizationId === organizationId || alert.organizationId === SYSTEM_ORGANIZATION_ID;

/** Notify on a recurrence that re-opens a resolved alert, or once the throttle window has passed. */
const shouldFire = (
  previous: AlertStatus,
  lastSeenAt: Date,
  now: Date,
  throttleSeconds: number,
): boolean =>
  previous === 'resolved' || now.getTime() - lastSeenAt.getTime() >= throttleSeconds * 1000;

/**
 * Mongo update for a recurrence. An aggregation pipeline, so the status decision reads the stored
 * status inside the same atomic write. Values go through $literal so a string starting with '$'
 * can't be read as a field path.
 */
export function recurrenceUpdate(input: AlertInput, now: Date): Document[] {
  const wasResolved = { $eq: ['$status', 'resolved'] };
  return [
    {
      $set: {
        count: { $add: ['$count', 1] },
        lastSeenAt: now,
        message: { $literal: input.message },
        severity: { $literal: input.severity },
        context: { $literal: input.context },
        status: { $cond: [wasResolved, 'firing', '$status'] },
        resolvedAt: { $cond: [wasResolved, null, '$resolvedAt'] },
      },
    },
  ];
}

export class InMemoryAlertRepository implements AlertRepository {
  private readonly byId = new Map<string, Alert>();
  /** Keyed by (organizationId, dedupeKey) — the same identity as Mongo's unique index. */
  private readonly byDedupe = new Map<string, Alert>();

  async record(input: AlertInput, throttleSeconds: number): Promise<Recorded> {
    const now = new Date();
    const dedupeId = `${input.organizationId}\u0000${input.dedupeKey}`;
    const existing = this.byDedupe.get(dedupeId);
    if (!existing) {
      const alert: Alert = {
        id: newId('alert'),
        organizationId: input.organizationId,
        type: input.type,
        severity: input.severity,
        status: 'firing',
        message: input.message,
        context: input.context,
        dedupeKey: input.dedupeKey,
        count: 1,
        firstSeenAt: now,
        lastSeenAt: now,
        resolvedAt: null,
      };
      this.byDedupe.set(dedupeId, alert);
      this.byId.set(alert.id, alert);
      return { alert, fired: true };
    }
    const fired = shouldFire(existing.status, existing.lastSeenAt, now, throttleSeconds);
    existing.count += 1;
    existing.lastSeenAt = now;
    existing.message = input.message;
    existing.severity = input.severity;
    existing.context = input.context;
    if (existing.status === 'resolved') {
      existing.status = 'firing';
      existing.resolvedAt = null;
    }
    return { alert: existing, fired };
  }

  async list(organizationId: string, limit: number): Promise<Alert[]> {
    return [...this.byId.values()]
      .filter((a) => isVisibleTo(a, organizationId))
      .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
      .slice(0, limit);
  }

  async setStatus(
    organizationId: string,
    id: string,
    status: AlertStatus,
    includeSystem = true,
  ): Promise<Alert | null> {
    const alert = this.byId.get(id);
    if (!alert || !isVisibleTo(alert, organizationId)) return null;
    if (!includeSystem && alert.organizationId === SYSTEM_ORGANIZATION_ID) return null;
    alert.status = status;
    alert.resolvedAt = status === 'resolved' ? new Date() : null;
    return alert;
  }
}

export class MongoAlertRepository implements AlertRepository {
  private readonly collection: Collection;
  constructor(db: Db) {
    this.collection = db.collection('alerts');
  }
  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ organizationId: 1, dedupeKey: 1 } as never, {
      unique: true,
    });
    await this.collection.createIndex({ organizationId: 1, lastSeenAt: -1 } as never);
  }

  async record(input: AlertInput, throttleSeconds: number): Promise<Recorded> {
    const now = new Date();
    const recurred = await this.recur(input, now, throttleSeconds);
    if (recurred) return recurred;

    const doc = {
      _id: newId('alert') as never,
      organizationId: input.organizationId,
      type: input.type,
      severity: input.severity,
      status: 'firing',
      message: input.message,
      context: input.context,
      dedupeKey: input.dedupeKey,
      count: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      resolvedAt: null,
    };
    try {
      await this.collection.insertOne(doc as never);
      return { alert: mapAlert(doc), fired: true };
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      // A concurrent first occurrence inserted it just now: count this one as a recurrence.
      const raced = await this.recur(input, now, throttleSeconds);
      if (!raced) throw err;
      return raced;
    }
  }

  /** Fold a recurrence into the existing alert atomically; null when it doesn't exist yet. */
  private async recur(
    input: AlertInput,
    now: Date,
    throttleSeconds: number,
  ): Promise<Recorded | null> {
    const before = (await this.collection.findOneAndUpdate(
      { organizationId: input.organizationId, dedupeKey: input.dedupeKey } as never,
      recurrenceUpdate(input, now),
      { returnDocument: 'before' },
    )) as unknown as { _id: string; status: AlertStatus; lastSeenAt: Date } | null;
    if (!before) return null;
    const after = await this.collection.findOne({ _id: before._id } as never);
    return {
      alert: mapAlert(after),
      fired: shouldFire(before.status, new Date(before.lastSeenAt), now, throttleSeconds),
    };
  }

  async list(organizationId: string, limit: number): Promise<Alert[]> {
    const docs = await this.collection
      .find({ organizationId: { $in: [organizationId, SYSTEM_ORGANIZATION_ID] } } as never)
      .sort({ lastSeenAt: -1 } as never)
      .limit(limit)
      .toArray();
    return docs.map(mapAlert);
  }

  async setStatus(
    organizationId: string,
    id: string,
    status: AlertStatus,
    includeSystem = true,
  ): Promise<Alert | null> {
    const scope = includeSystem
      ? { $in: [organizationId, SYSTEM_ORGANIZATION_ID] }
      : organizationId;
    const doc = await this.collection.findOneAndUpdate(
      { _id: id, organizationId: scope } as never,
      { $set: { status, resolvedAt: status === 'resolved' ? new Date() : null } },
      { returnDocument: 'after' },
    );
    return doc ? mapAlert(doc) : null;
  }
}

function mapAlert(doc: unknown): Alert {
  const { _id, ...rest } = doc as { _id: string } & Record<string, unknown>;
  return { id: _id, ...rest } as unknown as Alert;
}
