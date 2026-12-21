import { describe, it, expect, beforeEach, vi } from 'vitest'
import BlockMonitor from '../../chains/blockMonitor.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { getClient } from '../helpers/redis.js'
import { seedChain, seedHealth, healthyUrl } from '../helpers/seed.js'
import { fakeNode, restBlock } from '../helpers/fakeNode.js'

const TM = '/cosmos/base/tendermint/v1beta1'

function blockRoutes(latest, count = 20) {
  const routes = { [`${TM}/blocks/latest`]: { body: restBlock({ height: latest, signatures: [{ validator_address: `SIG${latest}` }] }) } }
  for (let h = latest - count; h <= latest; h++) {
    routes[`${TM}/blocks/${h}`] = { body: restBlock({ height: h, signatures: [{ validator_address: `SIG${h}` }, { validator_address: null }] }) }
  }
  return routes
}

describe('BlockMonitor (REST fallback)', () => {
  let client, node

  beforeEach(async () => {
    client = await getClient()
    await seedChain(client, 'testchain')
    node = await fakeNode(blockRoutes(100))
    // no rpc available, so the monitor fetches blocks over REST
    await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url)] })
  })

  async function refresh() {
    const chains = await ChainRegistry(client, { config: {} }).getChains()
    await BlockMonitor().refreshChains(client, chains)
    // refreshChains queues work without awaiting it
    await vi.waitFor(async () => expect(await client.exists('blocks:testchain#95')).toBe(1))
  }

  it('stores the latest block and MAX_BLOCKS of history', async () => {
    await refresh()
    expect(await client.json.get('blocks:testchain')).toEqual({
      height: 100, time: expect.any(String), signatures: ['SIG100']
    })
    const keys = (await client.keys('blocks:testchain#*')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    // MAX_BLOCKS=5 in vitest config: latest plus 5 previous blocks
    expect(keys).toEqual([95, 96, 97, 98, 99, 100].map(h => `blocks:testchain#${h}`))
    expect(await client.json.get('blocks:testchain#99')).toMatchObject({ height: 99, signatures: ['SIG99', null] })
  })

  it('expires historic blocks after 4 hours', async () => {
    await refresh()
    const ttl = await client.ttl('blocks:testchain#99')
    expect(ttl).toBeGreaterThan(4 * 60 * 60 - 10)
    expect(ttl).toBeLessThanOrEqual(4 * 60 * 60)
  })

  it('does not refetch blocks that are already stored', async () => {
    await client.json.set('blocks:testchain#99', '$', { height: 99, time: 't', signatures: [] })
    const chains = await ChainRegistry(client, { config: {} }).getChains()
    await BlockMonitor().refreshChains(client, chains)
    await vi.waitFor(async () => expect(await client.exists('blocks:testchain')).toBe(1))
    await new Promise(r => setTimeout(r, 100))
    expect(node.requestsTo(`${TM}/blocks/98`)).toHaveLength(0)
    expect(await client.exists('blocks:testchain#98')).toBe(0)
  })
})
