import type { Collection, Db } from 'mongodb';
import type { Alert, AlertInput, AlertRepository, AlertStatus } from '@promptshield/core';
import { newId } from '../../utils/id';

export class InMemoryAlertRepository implements AlertRepository {
  private readonly byId = new Map<string, Alert>();
  private readonly byDedupe = new Map<string, Alert>();

  async record(input: AlertInput, throttleSeconds: number): Promise<{ alert: Alert; fired: boolean }> {
    const now = new Date();
    const existing = this.byDedupe.get(input.dedupeKey);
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
      this.byDedupe.set(input.dedupeKey, alert);
      this.byId.set(alert.id, alert);
      return { alert, fired: true };
    }
    const elapsed = now.getTime() - existing.lastSeenAt.getTime();
    existing.count += 1;
    existing.lastSeenAt = now;
    existing.message = input.message;
    existing.severity = input.severity;
    existing.context = input.context;
    if (existing.status === 'resolved') {
      existing.status = 'firing';
      existing.resolvedAt = null;
    }
    return { alert: existing, fired: elapsed >= throttleSeconds * 1000 };
  }

  async list(organizationId: string, limit: number): Promise<Alert[]> {
    return [...this.byId.values()]
      .filter((a) => a.organizationId === organizationId)
      .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
      .slice(0, limit);
  }

  async setStatus(id: string, status: AlertStatus): Promise<Alert | null> {
    const alert = this.byId.get(id);
    if (!alert) return null;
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
    await this.collection.createIndex({ organizationId: 1, dedupeKey: 1 } as never, { unique: true });
    await this.collection.createIndex({ organizationId: 1, lastSeenAt: -1 } as never);
  }

  async record(input: AlertInput, throttleSeconds: number): Promise<{ alert: Alert; fired: boolean }> {
    const now = new Date();
    const existing = await this.collection.findOne({
      organizationId: input.organizationId,
      dedupeKey: input.dedupeKey,
    } as never);
    if (!existing) {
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
        // lost the race — fall through to update path below
      }
    }
    const prev = (existing ?? (await this.collection.findOne({ organizationId: input.organizationId, dedupeKey: input.dedupeKey } as never))!) as unknown as { _id: unknown; lastSeenAt: Date };
    const elapsed = now.getTime() - new Date(prev.lastSeenAt).getTime();
    await this.collection.updateOne({ _id: prev._id } as never, {
      $inc: { count: 1 },
      $set: { lastSeenAt: now, message: input.message, severity: input.severity, context: input.context, status: 'firing', resolvedAt: null },
    });
    const updated = await this.collection.findOne({ _id: (prev as { _id: unknown })._id } as never);
    return { alert: mapAlert(updated), fired: elapsed >= throttleSeconds * 1000 };
  }

  async list(organizationId: string, limit: number): Promise<Alert[]> {
    const docs = await this.collection
      .find({ organizationId } as never)
      .sort({ lastSeenAt: -1 } as never)
      .limit(limit)
      .toArray();
    return docs.map(mapAlert);
  }

  async setStatus(id: string, status: AlertStatus): Promise<Alert | null> {
    await this.collection.updateOne({ _id: id as never }, {
      $set: { status, resolvedAt: status === 'resolved' ? new Date() : null },
    });
    const doc = await this.collection.findOne({ _id: id as never });
    return doc ? mapAlert(doc) : null;
  }
}

function mapAlert(doc: unknown): Alert {
  const { _id, ...rest } = doc as { _id: string } & Record<string, unknown>;
  return { id: _id, ...rest } as unknown as Alert;
}
