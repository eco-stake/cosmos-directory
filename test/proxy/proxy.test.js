import { describe, it, expect, beforeEach } from 'vitest'
import { request } from '../helpers/app.js'
import { getClient } from '../helpers/redis.js'
import { seedChain, seedHealth, healthyUrl } from '../helpers/seed.js'
import { fakeNode, closedAddress } from '../helpers/fakeNode.js'

const BALANCE_PATH = '/cosmos/bank/v1beta1/balances/test1abc'

describe('REST/RPC proxy', () => {
  let client

  beforeEach(async () => {
    client = await getClient()
    await seedChain(client, 'testchain')
  })

  async function nodeWith(type, routes, healthOverrides = {}) {
    const node = await fakeNode(routes)
    await seedHealth(client, 'testchain', { [type]: [healthyUrl(node.url, healthOverrides)] })
    return node
  }

  describe('routing', () => {
    it('proxies rest requests to the best node, stripping the chain name', async () => {
      const node = await nodeWith('rest', { [BALANCE_PATH]: { body: { balances: [] } } })
      const res = await request('rest').get(`/testchain${BALANCE_PATH}?pagination.limit=1`)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ balances: [] })
      expect(node.requests).toHaveLength(1)
      expect(node.requests[0].path).toBe(BALANCE_PATH)
      expect(node.requests[0].query).toBe('?pagination.limit=1')
    })

    it('proxies the chain root with a trailing slash', async () => {
      const node = await nodeWith('rpc', { '/': { body: { ok: true } } })
      const res = await request('rpc').get('/testchain/')
      expect(res.body).toEqual({ ok: true })
      expect(node.requests[0].path).toBe('/')
    })

    it('proxies rpc requests to rpc nodes only', async () => {
      const rpc = await fakeNode({ '/status': { body: { result: 'rpc' } } })
      const rest = await fakeNode({ '/status': { body: { result: 'rest' } } })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url)], rest: [healthyUrl(rest.url)] })
      const res = await request('rpc').get('/testchain/status')
      expect(res.body).toEqual({ result: 'rpc' })
      expect(rest.requests).toHaveLength(0)
    })

    it('sets upstream request headers', async () => {
      const node = await nodeWith('rest', { [BALANCE_PATH]: { body: {} } })
      await request('rest').get(`/testchain${BALANCE_PATH}`)
      const { headers } = node.requests[0]
      expect(headers['user-agent']).toBe('cosmos-directory')
      expect(headers['host']).toBe(`127.0.0.1:${node.port}`)
      expect(headers['x-forwarded-for']).toBeDefined()
      expect(headers['x-forwarded-host']).toBe('rest.cosmos.directory')
    })

    it('adds a wildcard CORS header to proxied responses', async () => {
      await nodeWith('rest', { [BALANCE_PATH]: { body: {}, headers: { 'Access-Control-Allow-Origin': 'https://only.me' } } })
      const res = await request('rest').get(`/testchain${BALANCE_PATH}`).set('Origin', 'https://example.com')
      expect(res.headers['access-control-allow-origin']).toBe('*')
    })

    it('passes through upstream status codes', async () => {
      await nodeWith('rest', { [BALANCE_PATH]: { status: 400, body: { code: 3, message: 'bad' } } })
      const res = await request('rest').get(`/testchain${BALANCE_PATH}`)
      expect(res.status).toBe(400)
      expect(res.body).toEqual({ code: 3, message: 'bad' })
    })

    it('forwards POST bodies', async () => {
      const node = await nodeWith('rpc', { '/': { body: { jsonrpc: '2.0', result: {} } } })
      const payload = { jsonrpc: '2.0', id: 1, method: 'status', params: {} }
      const res = await request('rpc').post('/testchain').send(payload)
      expect(res.status).toBe(200)
      expect(node.requests[0].method).toBe('POST')
      expect(JSON.parse(node.requests[0].body)).toEqual(payload)
    })

    it('follows upstream redirects', async () => {
      const target = await fakeNode({ '/moved/status': { body: { redirected: true } } })
      const node = await nodeWith('rpc', { '/status': { redirect: `${target.url}/moved/status` } })
      const res = await request('rpc').get('/testchain/status')
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ redirected: true })
      expect(node.requests).toHaveLength(1)
    })

    it('uses private apis from config', async () => {
      const node = await fakeNode({ [BALANCE_PATH]: { body: { private: true } } })
      await seedHealth(client, 'testchain', { 'private-rest': [healthyUrl(node.url)] })
      const res = await request('rest').get(`/testchain${BALANCE_PATH}`)
      expect(res.body).toEqual({ private: true })
    })

    it('uses the redirected finalAddress', async () => {
      const node = await fakeNode({ '/sub/status': { body: { ok: true } } })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl('https://registry.example', { finalAddress: `${node.url}/sub/` })] })
      const res = await request('rpc').get('/testchain/status')
      expect(res.body).toEqual({ ok: true })
    })
  })

  describe('errors', () => {
    it('returns 404 for an unknown chain', async () => {
      const res = await request('rest').get(`/missing${BALANCE_PATH}`)
      expect(res.status).toBe(404)
      expect(res.text).toBe('Chain not found')
    })

    it('returns 404 for the root path', async () => {
      const res = await request('rest').get('/')
      expect(res.status).toBe(404)
      expect(res.text).toBe('Chain not found')
    })

    it('returns 502 when no node is available', async () => {
      await seedHealth(client, 'testchain', { rest: [healthyUrl('http://127.0.0.1:1', { available: false })] })
      const res = await request('rest').get(`/testchain${BALANCE_PATH}`)
      expect(res.status).toBe(502)
      expect(res.text).toBe('No servers available')
    })

    it('returns 502 when the chain has no health data', async () => {
      const res = await request('rpc').get('/testchain/status')
      expect(res.status).toBe(502)
    })

    it('returns 5xx when the upstream refuses the connection', async () => {
      await seedHealth(client, 'testchain', { rest: [healthyUrl(await closedAddress())] })
      const res = await request('rest').get(`/testchain${BALANCE_PATH}`)
      expect(res.status).toBe(503)
    })
  })

  describe('X-Cosmos-Require-Index', () => {
    let indexed, notIndexed, unknown

    beforeEach(async () => {
      indexed = await fakeNode({ '/status': { body: { node: 'indexed' } } })
      notIndexed = await fakeNode({ '/status': { body: { node: 'off' } } })
      unknown = await fakeNode({ '/status': { body: { node: 'unknown' } } })
      await seedHealth(client, 'testchain', { rpc: [
        healthyUrl(indexed.url, { txIndex: true }),
        healthyUrl(notIndexed.url, { txIndex: false }),
        healthyUrl(unknown.url)
      ] })
    })

    it.each(['1', 'true', 'TRUE', 'True'])('only uses indexed nodes when set to %s', async (value) => {
      for (let i = 0; i < 10; i++) {
        const res = await request('rpc').get('/testchain/status').set('X-Cosmos-Require-Index', value)
        expect(res.body).toEqual({ node: 'indexed' })
      }
    })

    it.each(['0', 'false', 'yes'])('ignores the value %s', async (value) => {
      const seen = new Set()
      for (let i = 0; i < 40; i++) {
        const res = await request('rpc').get('/testchain/status').set('X-Cosmos-Require-Index', value)
        seen.add(res.body.node)
      }
      expect(seen.size).toBeGreaterThan(1)
    })

    it('returns 502 when no node has tx_index enabled', async () => {
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(notIndexed.url, { txIndex: false }), healthyUrl(unknown.url)] })
      const res = await request('rpc').get('/testchain/status').set('X-Cosmos-Require-Index', '1')
      expect(res.status).toBe(502)
      expect(res.text).toBe('No servers available')
    })
  })
})
