import type { Collection, Db } from 'mongodb';
import type { EvalScorecard, ScorecardRepository } from '@promptshield/core';

export class InMemoryScorecardRepository implements ScorecardRepository {
  private readonly cards: EvalScorecard[] = [];
  async insert(card: EvalScorecard): Promise<void> {
    this.cards.push(card);
  }
  async list(organizationId: string, limit: number): Promise<EvalScorecard[]> {
    return this.cards
      .filter((c) => c.organizationId === organizationId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }
}

export class MongoScorecardRepository implements ScorecardRepository {
  private readonly collection: Collection;
  constructor(db: Db) {
    this.collection = db.collection('evalScorecards');
  }
  async insert(card: EvalScorecard): Promise<void> {
    const { id, ...rest } = card;
    await this.collection.insertOne({ _id: id as never, ...rest });
  }
  async list(organizationId: string, limit: number): Promise<EvalScorecard[]> {
    const docs = await this.collection
      .find({ organizationId } as never)
      .sort({ createdAt: -1 } as never)
      .limit(limit)
      .toArray();
    return docs.map((d) => {
      const { _id, ...rest } = d as unknown as { _id: string } & Record<string, unknown>;
      return { id: _id, ...rest } as unknown as EvalScorecard;
    });
  }
}
