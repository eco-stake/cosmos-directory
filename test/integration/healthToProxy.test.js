import { describe, it, expect } from 'vitest'
import HealthMonitor from '../../status/healthMonitor.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { request } from '../helpers/app.js'
import { getClient } from '../helpers/redis.js'
import { seedChain } from '../helpers/seed.js'
import { fakeNode, rpcRoutes, restRoutes } from '../helpers/fakeNode.js'

const BALANCES = '/cosmos/bank/v1beta1/balances/test1abc'

describe('health checks drive the proxy', () => {
  it('routes traffic only to healthy nodes', async () => {
    const client = await getClient()
    const staleTime = new Date(Date.now() - 60 * 60 * 1000).toISOString()

    const healthyRest = await fakeNode({ ...restRoutes({ height: 2000 }), [BALANCES]: { body: { node: 'healthy' } } })
    const staleRest = await fakeNode({ ...restRoutes({ height: 2000, time: staleTime }), [BALANCES]: { body: { node: 'stale' } } })
    const wrongChainRest = await fakeNode({ ...restRoutes({ chainId: 'other-1' }), [BALANCES]: { body: { node: 'wrong' } } })
    const rpc = await fakeNode({ ...rpcRoutes({ height: 2001, txIndex: 'off' }) })

    await seedChain(client, 'testchain', { chain: { apis: {
      rest: [healthyRest.url, staleRest.url, wrongChainRest.url].map(address => ({ address, provider: 'p' })),
      rpc: [{ address: rpc.url, provider: 'p' }]
    } } })

    const chains = await ChainRegistry(client, { config: {} }).getChains()
    await HealthMonitor().refreshApis(client, chains)

    // status API reflects the health checks
    const status = await request('status').get('/testchain')
    expect(status.body).toMatchObject({
      name: 'testchain',
      height: 2001,
      available: true,
      rest: { available: true, height: 2000, best: [{ address: `${healthyRest.url}/`, provider: 'p' }] },
      rpc: { available: true, height: 2001 }
    })
    expect(status.body.rest.current[staleRest.url].lastError).toMatch(/block delay/)
    expect(status.body.rest.current[wrongChainRest.url].lastError).toMatch(/chain ID/)

    // chains API reflects the proxy status
    const chain = await request('chains').get('/testchain')
    expect(chain.body.chain).toMatchObject({ height: 2001, proxy_status: { rest: true, rpc: true } })

    // proxy only uses the healthy node
    for (let i = 0; i < 10; i++) {
      const res = await request('rest').get(`/testchain${BALANCES}`)
      expect(res.body).toEqual({ node: 'healthy' })
    }
    expect(staleRest.requestsTo(BALANCES)).toHaveLength(0)
    expect(wrongChainRest.requestsTo(BALANCES)).toHaveLength(0)

    // tx_index requirement is driven by detection
    const indexed = await request('rpc').get('/testchain/status').set('X-Cosmos-Require-Index', 'true')
    expect(indexed.status).toBe(502)
  })
})
