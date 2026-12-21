import { describe, it, expect, beforeEach } from 'vitest'
import HealthMonitor from '../../status/healthMonitor.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { getClient } from '../helpers/redis.js'
import { seedChain, seedChainRegistry, seedHealth, healthyUrl } from '../helpers/seed.js'
import { chainJson } from '../fixtures/index.js'
import { fakeNode, closedAddress, rpcRoutes, restRoutes, restBlock, rpcBlock } from '../helpers/fakeNode.js'

const REST_LATEST = '/cosmos/base/tendermint/v1beta1/blocks/latest'
const REST_NODE_INFO = '/cosmos/base/tendermint/v1beta1/node_info'
const MINUTE = 60 * 1000

describe('HealthMonitor', () => {
  let client

  beforeEach(async () => {
    client = await getClient()
  })

  async function seedApis({ rpc = [], rest = [] }) {
    await seedChain(client, 'testchain', { chain: { apis: {
      rpc: rpc.map(address => ({ address, provider: 'p' })),
      rest: rest.map(address => ({ address, provider: 'p' }))
    } } })
  }

  async function refresh(config = {}) {
    const chains = await ChainRegistry(client, { config }).getChains()
    await HealthMonitor().refreshApis(client, chains)
    return client.json.get('health:testchain')
  }

  describe('healthy nodes', () => {
    it('records health for rpc and rest nodes', async () => {
      const rpc = await fakeNode(rpcRoutes({ height: 1234 }))
      const rest = await fakeNode(restRoutes({ height: 1233 }))
      await seedApis({ rpc: [rpc.url], rest: [rest.url] })

      const before = Date.now()
      const health = await refresh()

      expect(Object.keys(health).sort()).toEqual(['private-rest', 'private-rpc', 'rest', 'rpc', 'service'])
      expect(health['private-rpc']).toEqual({})

      const rpcHealth = health.rpc[rpc.url]
      expect(rpcHealth).toMatchObject({
        url: { address: rpc.url, provider: 'p' },
        finalAddress: `${rpc.url}/`,
        available: true,
        blockHeight: 1234,
        errorCount: 0,
        txIndex: true
      })
      expect(rpcHealth.responseTime).toBeTypeOf('number')
      expect(rpcHealth.blockTime).toBeTypeOf('number')
      expect(rpcHealth.lastSuccessAt).toBeGreaterThanOrEqual(before)
      expect(rpcHealth.lastCheck).toBeGreaterThanOrEqual(before)
      expect(rpcHealth.txIndexCheckedAt).toBeGreaterThanOrEqual(before)
      expect(Object.keys(rpcHealth).sort()).toMatchSnapshot()

      expect(health.rest[rest.url]).toMatchObject({ available: true, blockHeight: 1233, finalAddress: `${rest.url}/`, txIndex: true })

      expect(rpc.requestsTo('/block')).toHaveLength(1)
      expect(rpc.requestsTo('/status')).toHaveLength(1)
      expect(rest.requestsTo(REST_LATEST)).toHaveLength(1)
      expect(rest.requestsTo(REST_NODE_INFO)).toHaveLength(1)
      expect(rpc.requests[0].headers['user-agent']).toBe('cosmos-directory')
    })

    it('handles addresses with a path and trailing slash', async () => {
      const rest = await fakeNode({ [`/api${REST_LATEST}`]: { body: restBlock() } })
      await seedApis({ rest: [`${rest.url}/api/`] })
      const health = await refresh()
      expect(health.rest[`${rest.url}/api/`]).toMatchObject({ available: true, finalAddress: `${rest.url}/api/` })
    })

    it('falls back to the legacy REST endpoint on 501', async () => {
      const rest = await fakeNode({
        [REST_LATEST]: { status: 501, body: { code: 12 } },
        '/blocks/latest': { body: restBlock({ height: 50 }) }
      })
      await seedApis({ rest: [rest.url] })
      const health = await refresh()
      expect(health.rest[rest.url]).toMatchObject({ available: true, blockHeight: 50, finalAddress: `${rest.url}/` })
    })

    it('records the final address after a redirect', async () => {
      const target = await fakeNode(restRoutes())
      const origin = await fakeNode({ [REST_LATEST]: { redirect: `${target.url}${REST_LATEST}` } })
      await seedApis({ rest: [origin.url] })
      const health = await refresh()
      expect(health.rest[origin.url]).toMatchObject({ available: true, finalAddress: `${target.url}/` })
      // tx_index is looked up on the redirected address
      expect(target.requestsTo(REST_NODE_INFO)).toHaveLength(1)
    })

    it('drops urls that are no longer in the registry', async () => {
      const rpc = await fakeNode(rpcRoutes())
      await seedApis({ rpc: [rpc.url] })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl('https://removed.example')] })
      const health = await refresh()
      expect(Object.keys(health.rpc)).toEqual([rpc.url])
    })
  })

  describe('errors', () => {
    it('marks a new node with the wrong chain id as unavailable', async () => {
      const rpc = await fakeNode(rpcRoutes({ chainId: 'other-1' }))
      await seedApis({ rpc: [rpc.url] })
      const health = await refresh()
      expect(health.rpc[rpc.url]).toMatchObject({
        available: false,
        errorCount: 1,
        lastError: 'Unexpected chain ID: other-1',
        blockHeight: 1000
      })
      expect(health.rpc[rpc.url].lastErrorAt).toBeTypeOf('number')
    })

    it('marks a node with a stale block as unavailable', async () => {
      const rest = await fakeNode(restRoutes({ time: new Date(Date.now() - 31 * MINUTE).toISOString() }))
      await seedApis({ rest: [rest.url] })
      const health = await refresh()
      expect(health.rest[rest.url].available).toBe(false)
      expect(health.rest[rest.url].lastError).toMatch(/^Unexpected block delay: \d+/)
    })

    it('accepts a block up to 30 minutes old', async () => {
      const rest = await fakeNode(restRoutes({ time: new Date(Date.now() - 29 * MINUTE).toISOString() }))
      await seedApis({ rest: [rest.url] })
      const health = await refresh()
      expect(health.rest[rest.url].available).toBe(true)
    })

    it('marks an unreachable node as unavailable', async () => {
      const address = await closedAddress()
      await seedApis({ rpc: [address] })
      const health = await refresh()
      expect(health.rpc[address]).toMatchObject({ available: false, errorCount: 1, blockHeight: 0 })
      expect(health.rpc[address].lastError).toMatch(/ECONNREFUSED/)
    })

    it('keeps a previously available node available while errors are within the limit', async () => {
      const rpc = await fakeNode(rpcRoutes({ chainId: 'other-1' }))
      await seedApis({ rpc: [rpc.url] })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { errorCount: 9, blockHeight: 900 })] })
      const health = await refresh()
      expect(health.rpc[rpc.url]).toMatchObject({ available: true, errorCount: 10 })
    })

    it('removes a node once it exceeds 10 errors', async () => {
      const rpc = await fakeNode(rpcRoutes({ chainId: 'other-1' }))
      await seedApis({ rpc: [rpc.url] })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { errorCount: 10 })] })
      const health = await refresh()
      expect(health.rpc[rpc.url]).toMatchObject({ available: false, errorCount: 11 })
    })

    it('stays unavailable while over the error limit even when healthy', async () => {
      const rpc = await fakeNode(rpcRoutes())
      await seedApis({ rpc: [rpc.url] })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { available: false, errorCount: 11, lastErrorAt: Date.now() - MINUTE })] })
      const health = await refresh()
      expect(health.rpc[rpc.url]).toMatchObject({ available: false, errorCount: 11 })
    })

    it('resets the error count on success after the 10 minute cooldown', async () => {
      const rpc = await fakeNode(rpcRoutes())
      await seedApis({ rpc: [rpc.url] })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { available: false, errorCount: 11, lastErrorAt: Date.now() - 11 * MINUTE })] })
      const health = await refresh()
      expect(health.rpc[rpc.url]).toMatchObject({ available: true, errorCount: 0 })
    })

    it('marks rate limited nodes', async () => {
      const rpc = await fakeNode({ '/block': { status: 429, body: {} } })
      await seedApis({ rpc: [rpc.url] })
      const health = await refresh()
      expect(health.rpc[rpc.url]).toMatchObject({ available: false, rateLimited: true })
      expect(health.rpc[rpc.url].rateLimitedAt).toBeTypeOf('number')
    })

    it('keeps a node rate limited for 3 days', async () => {
      const rpc = await fakeNode(rpcRoutes())
      await seedApis({ rpc: [rpc.url] })
      const DAY = 24 * 60 * MINUTE
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { rateLimited: true, rateLimitedAt: Date.now() - 2 * DAY })] })
      expect((await refresh()).rpc[rpc.url]).toMatchObject({ available: true, rateLimited: true })

      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { rateLimited: true, rateLimitedAt: Date.now() - 4 * DAY })] })
      expect((await refresh()).rpc[rpc.url]).toMatchObject({ available: true, rateLimited: false })
    })
  })

  describe('tx_index detection', () => {
    it.each([['on', true], ['off', false]])('detects tx_index %s on rpc nodes', async (value, expected) => {
      const rpc = await fakeNode(rpcRoutes({ txIndex: value }))
      await seedApis({ rpc: [rpc.url] })
      expect((await refresh()).rpc[rpc.url].txIndex).toBe(expected)
    })

    it.each([['on', true], ['off', false]])('detects tx_index %s on rest nodes', async (value, expected) => {
      const rest = await fakeNode(restRoutes({ txIndex: value }))
      await seedApis({ rest: [rest.url] })
      expect((await refresh()).rest[rest.url].txIndex).toBe(expected)
    })

    it('leaves tx_index unknown when the lookup fails', async () => {
      const rpc = await fakeNode({ '/block': { body: rpcBlock() } })
      await seedApis({ rpc: [rpc.url] })
      const health = await refresh()
      expect(health.rpc[rpc.url].available).toBe(true)
      expect(health.rpc[rpc.url].txIndex).toBeUndefined()
      expect(health.rpc[rpc.url].txIndexCheckedAt).toBeTypeOf('number')
    })

    it('does not look up tx_index again within an hour', async () => {
      const rpc = await fakeNode(rpcRoutes({ txIndex: 'off' }))
      await seedApis({ rpc: [rpc.url] })
      const checkedAt = Date.now() - 30 * MINUTE
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { txIndex: true, txIndexCheckedAt: checkedAt })] })
      const health = await refresh()
      expect(rpc.requestsTo('/status')).toHaveLength(0)
      expect(health.rpc[rpc.url]).toMatchObject({ txIndex: true, txIndexCheckedAt: checkedAt })
    })

    it('looks up tx_index again after an hour', async () => {
      const rpc = await fakeNode(rpcRoutes({ txIndex: 'off' }))
      await seedApis({ rpc: [rpc.url] })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { txIndex: true, txIndexCheckedAt: Date.now() - 61 * MINUTE })] })
      const health = await refresh()
      expect(rpc.requestsTo('/status')).toHaveLength(1)
      expect(health.rpc[rpc.url].txIndex).toBe(false)
    })

    it('keeps the previous value when a refresh fails', async () => {
      const rpc = await fakeNode({ ...rpcRoutes(), '/status': { status: 500, body: {} } })
      await seedApis({ rpc: [rpc.url] })
      const stale = Date.now() - 61 * MINUTE
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { txIndex: true, txIndexCheckedAt: stale })] })
      const health = await refresh()
      expect(health.rpc[rpc.url].txIndex).toBe(true)
      expect(health.rpc[rpc.url].txIndexCheckedAt).toBeGreaterThan(stale)
    })

    it('keeps the previous value when the node errors', async () => {
      const rpc = await fakeNode(rpcRoutes({ chainId: 'other-1' }))
      await seedApis({ rpc: [rpc.url] })
      await seedHealth(client, 'testchain', { rpc: [healthyUrl(rpc.url, { txIndex: true, txIndexCheckedAt: Date.now() })] })
      const health = await refresh()
      expect(health.rpc[rpc.url]).toMatchObject({ txIndex: true, errorCount: 1 })
    })
  })

  describe('configured apis', () => {
    it('checks private and service apis from config', async () => {
      const privateRpc = await fakeNode(rpcRoutes())
      const privateRest = await fakeNode(restRoutes())
      const service = await fakeNode(restRoutes())
      await seedApis({})
      const health = await refresh({ testchain: {
        privateApis: { rpc: [{ address: privateRpc.url, provider: 'me' }], rest: [{ address: privateRest.url }] },
        serviceApis: [{ address: service.url }]
      } })
      expect(health['private-rpc'][privateRpc.url]).toMatchObject({
        available: true, url: { address: privateRpc.url, provider: 'me', private: true }
      })
      expect(health['private-rest'][privateRest.url]).toMatchObject({ available: true, url: { private: true } })
      expect(health.service[service.url]).toMatchObject({ available: true, url: { service: true } })
    })
  })

  it('checks every chain in the registry', async () => {
    const a = await fakeNode(rpcRoutes({ chainId: 'chaina-1' }))
    const b = await fakeNode(rpcRoutes({ chainId: 'chainb-1' }))
    await seedChainRegistry(client, {
      chaina: { chain: chainJson('chaina', { apis: { rpc: [{ address: a.url }] } }) },
      chainb: { chain: chainJson('chainb', { apis: { rpc: [{ address: b.url }] } }) }
    })
    const chains = await ChainRegistry(client, { config: {} }).getChains()
    await HealthMonitor().refreshApis(client, chains)
    expect((await client.json.get('health:chaina')).rpc[a.url].available).toBe(true)
    expect((await client.json.get('health:chainb')).rpc[b.url].available).toBe(true)
  })
})
