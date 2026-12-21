import { afterAll, beforeEach, vi } from 'vitest'
import { getClient, closeClient } from './helpers/redis.js'

if (process.env.DEBUG !== '1') {
  vi.spyOn(console, 'log').mockImplementation(() => {})
}

beforeEach(async () => {
  const client = await getClient()
  await client.flushDb()
})

afterAll(async () => {
  await closeClient()
})
