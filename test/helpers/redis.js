import { inject } from 'vitest'
import { redisClient } from '../../redisClient.js'

let client

// Each worker gets its own DB index so files can run in parallel
export function databaseIndex() {
  const id = parseInt(process.env.VITEST_POOL_ID || process.env.VITEST_WORKER_ID || '1')
  return (id % 15) + 1
}

export async function getClient() {
  if (!client) {
    client = await redisClient({ url: inject('redisUrl'), database: databaseIndex() })
  }
  return client
}

// The setup file connects before every test, so this is safe inside tests
export function currentClient() {
  if (!client) throw new Error('Redis client not connected yet')
  return client
}

export async function closeClient() {
  if (client) {
    await client.close()
    client = undefined
  }
}
