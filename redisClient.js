import { createClient } from 'redis';

export async function redisClient(opts = {}) {
  const REDIS_HOST = process.env.REDIS_HOST || 'redis';
  const REDIS_PORT = process.env.REDIS_PORT || 6379;
  const REDIS_DB = opts.database ?? process.env.REDIS_DB ?? 0;
  const url = opts.url || `redis://${REDIS_HOST}:${REDIS_PORT}`

  const client = createClient({
    url,
    database: parseInt(REDIS_DB)
  });

  client.on('error', (err) => console.log('Redis Client Error', err));

  await client.connect();
  return client;
}
