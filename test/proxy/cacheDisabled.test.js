import { describe, it, expect, vi } from 'vitest'

// DISABLE_CACHE is read when proxyController.js is first imported
vi.hoisted(() => { process.env.DISABLE_CACHE = '1' })

const { request, buildApp } = await import('../helpers/app.js')
const { getClient } = await import('../helpers/redis.js')
const { seedChain, seedHealth, healthyUrl } = await import('../helpers/seed.js')
const { fakeNode } = await import('../helpers/fakeNode.js')

describe('proxy cache with DISABLE_CACHE=1', () => {
  it('never serves from cache', async () => {
    const client = await getClient()
    await seedChain(client, 'testchain')
    const path = '/cosmos/staking/v1beta1/validators'
    const node = await fakeNode({ [path]: { body: { validators: [] } } })
    await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url)] })
    const app = buildApp()

    await request('rest', { app }).get(`/testchain${path}`)
    await new Promise(r => setTimeout(r, 100))
    const res = await request('rest', { app }).get(`/testchain${path}`)
    expect(res.status).toBe(200)
    expect(res.headers['x-cached-response']).toBeUndefined()
    expect(node.requestsTo(path)).toHaveLength(2)
    expect(await client.keys('cache:*')).toEqual([])
  })
})
