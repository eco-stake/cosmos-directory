import { describe, it, expect, beforeEach, vi } from 'vitest'
import { request, buildApp } from '../helpers/app.js'
import { getClient } from '../helpers/redis.js'
import { seedChain, seedHealth, healthyUrl } from '../helpers/seed.js'
import { fakeNode } from '../helpers/fakeNode.js'

const VALIDATORS = '/cosmos/staking/v1beta1/validators'
const SMALL = { validators: [{ operator_address: 'a' }] }
const LARGE = { validators: Array.from({ length: 50 }, (_, i) => ({ operator_address: `testvaloper${i}`, moniker: 'x'.repeat(20) })) }

describe('proxy cache', () => {
  let client, node, app

  beforeEach(async () => {
    client = await getClient()
    await seedChain(client, 'testchain')
    node = await fakeNode({
      [VALIDATORS]: { body: SMALL },
      '/cosmos/gov/v1beta1/proposals': { body: LARGE },
      '/cosmos/gov/v1beta1/proposals/12/tally': { body: { tally: {} } },
      '/cosmos/staking/v1beta1/delegations/test1abc': { body: { delegation_responses: [] } },
      '/cosmos/bank/v1beta1/balances/test1abc': { body: { balances: [] } },
      '/cosmos/staking/v1beta1/params': { status: 500, body: { error: true } }
    })
    await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url)] })
    app = buildApp()
  })

  const get = (path) => request('rest', { app }).get(`/testchain${path}`)

  // The proxied response reaches the client before koaCache writes to redis,
  // so wait for the entry before making the next request
  async function getAndCache(path) {
    const res = await get(path)
    await vi.waitFor(async () => expect(await client.exists(`cache:rest:/testchain${path}`)).toBe(1))
    return res
  }

  async function expectNothingCached() {
    await new Promise(r => setTimeout(r, 100))
    expect(await client.keys('cache:*')).toEqual([])
  }

  it.each([
    VALIDATORS,
    '/cosmos/gov/v1beta1/proposals',
    '/cosmos/gov/v1beta1/proposals/12/tally',
    '/cosmos/staking/v1beta1/delegations/test1abc'
  ])('caches %s', async (path) => {
    const first = await getAndCache(path)
    expect(first.status).toBe(200)
    expect(first.headers['x-cached-response']).toBeUndefined()

    const second = await get(path)
    expect(second.status).toBe(200)
    expect(second.headers['x-cached-response']).toBe('HIT')
    expect(second.body).toEqual(first.body)
    expect(node.requestsTo(path)).toHaveLength(1)
  })

  it('stores the cached response in redis with a TTL', async () => {
    await getAndCache(VALIDATORS)
    const key = `cache:rest:/testchain${VALIDATORS}`
    const cached = JSON.parse(await client.get(key))
    expect(cached.body).toBe(JSON.stringify(SMALL))
    expect(cached.type).toContain('application/json')
    const ttl = await client.ttl(key)
    expect(ttl).toBeGreaterThan(50)
    expect(ttl).toBeLessThanOrEqual(60)
  })

  it('caches rest and rpc requests separately', async () => {
    const rpc = await fakeNode({ [VALIDATORS]: { body: { from: 'rpc' } } })
    await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url)], rpc: [healthyUrl(rpc.url)] })
    await getAndCache(VALIDATORS)
    const res = await request('rpc', { app }).get(`/testchain${VALIDATORS}`)
    expect(res.headers['x-cached-response']).toBeUndefined()
    expect(res.body).toEqual({ from: 'rpc' })
    expect(rpc.requestsTo(VALIDATORS)).toHaveLength(1)
  })

  it('asks upstreams for uncompressed responses', async () => {
    await get(VALIDATORS)
    expect(node.requestsTo(VALIDATORS)[0].headers['accept-encoding']).toBe('identity')
  })

  it('passes through but does not cache responses an upstream compresses anyway', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    node.routes[VALIDATORS] = { body: LARGE, gzip: true }
    const first = await get(VALIDATORS)
    expect(first.status).toBe(200)
    expect(first.headers['content-encoding']).toBe('gzip')
    expect(first.body).toEqual(LARGE)
    await expectNothingCached()
    const second = await get(VALIDATORS)
    expect(second.headers['x-cached-response']).toBeUndefined()
    expect(second.body).toEqual(LARGE)
    expect(consoleError).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('caches each query string separately', async () => {
    await get(`${VALIDATORS}?status=BOND_STATUS_BONDED`)
    await get(`${VALIDATORS}?status=BOND_STATUS_UNBONDED`)
    expect(node.requestsTo(VALIDATORS)).toHaveLength(2)
  })

  it('does not cache other paths', async () => {
    await get('/cosmos/bank/v1beta1/balances/test1abc')
    await expectNothingCached()
    const res = await get('/cosmos/bank/v1beta1/balances/test1abc')
    expect(res.headers['x-cached-response']).toBeUndefined()
    expect(node.requestsTo('/cosmos/bank/v1beta1/balances/test1abc')).toHaveLength(2)
  })

  it('does not cache error responses', async () => {
    node.routes[VALIDATORS] = { status: 500, body: { error: true } }
    await get(VALIDATORS)
    await expectNothingCached()
    node.routes[VALIDATORS] = { body: SMALL }
    const res = await get(VALIDATORS)
    expect(res.status).toBe(200)
    expect(res.headers['x-cached-response']).toBeUndefined()
    expect(node.requestsTo(VALIDATORS)).toHaveLength(2)
  })

  it('does not cache POST requests', async () => {
    await request('rest', { app }).post(`/testchain${VALIDATORS}`).send({})
    await expectNothingCached()
    await request('rest', { app }).post(`/testchain${VALIDATORS}`).send({})
    expect(node.requestsTo(VALIDATORS)).toHaveLength(2)
  })

  it('serves large cached responses gzipped when accepted', async () => {
    const path = '/cosmos/gov/v1beta1/proposals'
    await getAndCache(path)
    const cached = JSON.parse(await client.get(`cache:rest:/testchain${path}`))
    expect(cached.gzip.type).toBe('Buffer')
    const res = await get(path).set('Accept-Encoding', 'gzip')
    expect(res.headers['x-cached-response']).toBe('HIT')
    expect(res.headers['content-encoding']).toBe('gzip')
    // supertest decompresses transparently
    expect(res.body).toEqual(LARGE)
  })

  it('gzips large cached responses from chunked upstreams (no Content-Length)', async () => {
    const path = '/cosmos/gov/v1beta1/proposals'
    node.routes[path] = { body: LARGE, chunked: true }
    await getAndCache(path)
    const cached = JSON.parse(await client.get(`cache:rest:/testchain${path}`))
    expect(cached.gzip.type).toBe('Buffer')
    const res = await get(path).set('Accept-Encoding', 'gzip')
    expect(res.headers['x-cached-response']).toBe('HIT')
    expect(res.headers['content-encoding']).toBe('gzip')
    expect(res.body).toEqual(LARGE)
  })

  it('does not gzip small cached responses', async () => {
    await getAndCache(VALIDATORS)
    const cached = JSON.parse(await client.get(`cache:rest:/testchain${VALIDATORS}`))
    expect(cached.gzip).toBeUndefined()
    const res = await get(VALIDATORS).set('Accept-Encoding', 'gzip')
    expect(res.headers['content-encoding']).toBe('identity')
  })

  it('serves cached responses uncompressed when gzip is not accepted', async () => {
    const path = '/cosmos/gov/v1beta1/proposals'
    await getAndCache(path)
    const res = await get(path).set('Accept-Encoding', 'identity')
    expect(res.headers['x-cached-response']).toBe('HIT')
    expect(res.headers['content-encoding']).toBe('identity')
    expect(res.body).toEqual(LARGE)
  })
})
