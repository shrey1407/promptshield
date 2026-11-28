import { MongoClient, type Db } from 'mongodb';

export interface MongoHandle {
  client: MongoClient;
  db: Db;
  close(): Promise<void>;
}

export async function connectMongo(uri: string, dbName: string): Promise<MongoHandle> {
  const client = new MongoClient(uri, { retryWrites: true });
  await client.connect();
  const db = client.db(dbName);
  return {
    client,
    db,
    close: () => client.close(),
  };
}
