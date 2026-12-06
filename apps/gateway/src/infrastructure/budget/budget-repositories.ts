import type { Db } from 'mongodb';
import type { Budget, BudgetRepository } from '@promptshield/core';
import { InMemoryRepository } from '../memory/in-memory-repositories';
import { MongoRepository } from '../mongo/mongo-repositories';

export class InMemoryBudgetRepository
  extends InMemoryRepository<Budget>
  implements BudgetRepository
{
  async findForScope(organizationId: string, projectId?: string | null): Promise<Budget[]> {
    return [...this.store.values()].filter(
      (b) =>
        b.organizationId === organizationId && (b.projectId == null || b.projectId === projectId),
    );
  }
  async list(organizationId: string): Promise<Budget[]> {
    return [...this.store.values()].filter((b) => b.organizationId === organizationId);
  }
}

export class MongoBudgetRepository extends MongoRepository<Budget> implements BudgetRepository {
  constructor(db: Db) {
    super(db, 'budgets');
  }
  async findForScope(organizationId: string, projectId?: string | null): Promise<Budget[]> {
    const docs = await this.collection
      .find({
        organizationId,
        $or: [
          { projectId: null },
          { projectId: { $exists: false } },
          { projectId: projectId ?? null },
        ],
      } as never)
      .toArray();
    return docs.map(mapBudget);
  }
  async list(organizationId: string): Promise<Budget[]> {
    const docs = await this.collection.find({ organizationId } as never).toArray();
    return docs.map(mapBudget);
  }
}

function mapBudget(doc: unknown): Budget {
  const { _id, ...rest } = doc as { _id: string } & Record<string, unknown>;
  return { id: _id, ...rest } as unknown as Budget;
}
