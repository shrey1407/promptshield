import Redis from 'ioredis';

export function createRedis(url: string): Redis {
  const client = new Redis(url, {
    maxRetriesPerRequest: 2,
    lazyConnect: false,
  });
  return client;
}
