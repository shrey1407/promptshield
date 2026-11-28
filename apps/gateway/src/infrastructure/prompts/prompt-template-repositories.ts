import type { Db } from 'mongodb';
import type { PromptTemplate, PromptTemplateRepository } from '@promptshield/core';
import { InMemoryRepository } from '../memory/in-memory-repositories';
import { MongoRepository } from '../mongo/mongo-repositories';

export class InMemoryPromptTemplateRepository
  extends InMemoryRepository<PromptTemplate>
  implements PromptTemplateRepository
{
  async list(organizationId: string): Promise<PromptTemplate[]> {
    return [...this.store.values()].filter((t) => t.organizationId === organizationId);
  }
}

export class MongoPromptTemplateRepository
  extends MongoRepository<PromptTemplate>
  implements PromptTemplateRepository
{
  constructor(db: Db) {
    super(db, 'promptTemplates');
  }
  async list(organizationId: string): Promise<PromptTemplate[]> {
    const docs = await this.collection.find({ organizationId } as never).toArray();
    return docs.map((d) => {
      const { _id, ...rest } = d as unknown as { _id: string } & Record<string, unknown>;
      return { id: _id, ...rest } as unknown as PromptTemplate;
    });
  }
}
