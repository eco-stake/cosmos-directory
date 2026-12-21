import { describe, it, expect, vi, afterEach } from 'vitest'
import { Server } from 'rpc-websockets'
import BlockMonitor from '../../chains/blockMonitor.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { getClient } from '../helpers/redis.js'
import { seedChain, seedHealth, healthyUrl } from '../helpers/seed.js'
import { fakeNode, restBlock } from '../helpers/fakeNode.js'

const TM = '/cosmos/base/tendermint/v1beta1'

describe('BlockMonitor (websocket)', () => {
  let server

  afterEach(async () => {
    await server?.close()
  })

  it('subscribes to NewBlock events and stores them', async () => {
    const client = await getClient()
    await seedChain(client, 'testchain')

    server = new Server({ host: '127.0.0.1', port: 0, path: '/websocket' })
    await new Promise(resolve => server.on('listening', resolve))
    const { port } = server.wss.address()
    const subscriptions = []
    server.register('subscribe', (params) => {
      subscriptions.push(params)
      return {}
    }, '/websocket')

    const rest = await fakeNode()
    for (let h = 190; h < 200; h++) rest.routes[`${TM}/blocks/${h}`] = { body: restBlock({ height: h }) }
    await seedHealth(client, 'testchain', {
      rpc: [healthyUrl(`http://127.0.0.1:${port}`)],
      rest: [healthyUrl(rest.url)]
    })

    const chains = await ChainRegistry(client, { config: {} }).getChains()
    await BlockMonitor().refreshChains(client, chains)

    await vi.waitFor(() => expect(subscriptions).toEqual([{ query: "tm.event='NewBlock'" }]))

    const { block } = restBlock({ height: 200, signatures: [{ validator_address: 'ABC' }] })
    const message = JSON.stringify({
      jsonrpc: '2.0', id: '1#event',
      result: { query: "tm.event='NewBlock'", data: { type: 'tendermint/event/NewBlock', value: { block } } }
    })
    server.wss.clients.forEach(ws => ws.send(message))

    await vi.waitFor(async () => expect(await client.exists('blocks:testchain#195')).toBe(1))
    expect(await client.json.get('blocks:testchain')).toMatchObject({ height: 200, signatures: ['ABC'] })
    expect(rest.requestsTo(`${TM}/blocks/199`)).toHaveLength(1)
  })
})
