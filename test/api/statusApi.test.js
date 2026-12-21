import { describe, it, expect, beforeEach } from 'vitest'
import { request } from '../helpers/app.js'
import { getClient } from '../helpers/redis.js'
import { seedChainRegistry, seedHealth, healthyUrl } from '../helpers/seed.js'
import { chainJson, assetlistJson } from '../fixtures/index.js'

describe('status API', () => {
  beforeEach(async () => {
    const client = await getClient()
    await seedChainRegistry(client, {
      testchain: { chain: chainJson('testchain'), assetlist: assetlistJson('testchain') },
      downchain: { chain: chainJson('downchain'), assetlist: assetlistJson('downchain') }
    })
    await seedHealth(client, 'testchain', {
      rpc: [healthyUrl('https://rpc.testchain.example', { blockHeight: 1002 })],
      rest: [
        healthyUrl('https://rest.testchain.example', { blockHeight: 1001 }),
        healthyUrl('https://down.testchain.example', { available: false, lastError: 'boom' })
      ]
    })
    await seedHealth(client, 'downchain', {
      rpc: [healthyUrl('https://rpc.downchain.example')],
      rest: [healthyUrl('https://rest.downchain.example', { available: false })]
    })
  })

  it('GET / summarises every chain', async () => {
    const res = await request('status').get('/')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      chains: [
        {
          name: 'testchain',
          height: 1002,
          available: true,
          rpc: { available: true, height: 1002, best: [{ address: 'https://rpc.testchain.example/', provider: 'test' }] },
          rest: { available: true, height: 1001, best: [{ address: 'https://rest.testchain.example/', provider: 'test' }] }
        },
        {
          name: 'downchain',
          height: 1000,
          available: false,
          rpc: { available: true, height: 1000, best: [{ address: 'https://rpc.downchain.example/', provider: 'test' }] },
          rest: { available: false, height: null, best: [] }
        }
      ]
    })
  })

  it('GET /:chain includes current health for every url', async () => {
    const res = await request('status').get('/testchain')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ name: 'testchain', height: 1002, available: true })
    expect(Object.keys(res.body.rest.current)).toEqual(['https://rest.testchain.example', 'https://down.testchain.example'])
    expect(res.body.rest.current['https://down.testchain.example']).toMatchObject({ available: false, lastError: 'boom' })
  })

  it('GET /:chain returns 404 for an unknown chain', async () => {
    const res = await request('status').get('/missing')
    expect(res.status).toBe(404)
    expect(res.text).toBe('Not found')
  })
})
