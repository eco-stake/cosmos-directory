import { describe, it, expect, beforeEach, vi } from 'vitest'
import { request } from '../helpers/app.js'
import { getClient } from '../helpers/redis.js'
import { seedChainRegistry, seedHealth, seedChainParams, healthyUrl } from '../helpers/seed.js'
import { chainJson, assetlistJson, COMMIT } from '../fixtures/index.js'

describe('chains API', () => {
  let client

  beforeEach(async () => {
    client = await getClient()
    await seedChainRegistry(client, {
      testchain: { chain: chainJson('testchain'), assetlist: assetlistJson('testchain') },
      otherchain: { chain: chainJson('otherchain', { codebase: undefined }), assetlist: assetlistJson('otherchain') }
    })
    await seedHealth(client, 'testchain', {
      rpc: [healthyUrl('https://rpc.testchain.example', { blockHeight: 1005 })],
      rest: [healthyUrl('https://rest.testchain.example', { blockHeight: 1000 })]
    })
    await seedChainParams(client, 'testchain', {
      chainId: 'testchain-1',
      params: { bonded_tokens: '100', calculated_apr: 0.1 },
      versions: { application_version: 'v2.0.0' },
      prices: { coingecko: { testchain: { usd: 1.5 } } }
    })
  })

  describe('GET /', () => {
    it('lists every chain with repository info', async () => {
      const res = await request('chains').get('/')
      expect(res.status).toBe(200)
      expect(res.body.repository).toEqual({
        url: 'https://github.com/cosmos/chain-registry',
        branch: 'master',
        commit: COMMIT.oid,
        timestamp: COMMIT.commit.author.timestamp
      })
      expect(res.body.chains.map(c => c.name)).toEqual(['testchain', 'otherchain'])
    })

    it('returns a summary of each chain', async () => {
      const res = await request('chains').get('/')
      const chain = res.body.chains[0]
      expect(chain).toMatchObject({
        name: 'testchain',
        path: 'testchain',
        chain_name: 'testchain',
        network_type: 'mainnet',
        pretty_name: 'Testchain',
        chain_id: 'testchain-1',
        status: 'live',
        bech32_prefix: 'test',
        slip44: 118,
        symbol: 'TEST',
        display: 'testchain',
        denom: 'utestchain',
        decimals: 6,
        coingecko_id: 'testchain',
        image: 'https://img.example/testchain.png',
        website: 'https://testchain.example',
        height: 1005,
        best_apis: {
          rest: [{ address: 'https://rest.testchain.example/', provider: 'test' }],
          rpc: [{ address: 'https://rpc.testchain.example/', provider: 'test' }]
        },
        proxy_status: { rest: true, rpc: true },
        versions: {
          application_version: 'v2.0.0',
          cosmos_sdk_version: '0.47.0',
          tendermint_version: '0.37.0',
          cosmwasm_version: '0.30'
        },
        cosmwasm_enabled: true,
        params: { bonded_tokens: '100', calculated_apr: 0.1 },
        prices: { coingecko: { testchain: { usd: 1.5 } } }
      })
      // summary does not include the raw chain.json fields
      expect(chain.apis).toBeUndefined()
      expect(Object.keys(chain).sort()).toMatchSnapshot()
    })

    it('handles chains without health or params', async () => {
      const res = await request('chains').get('/')
      const chain = res.body.chains[1]
      expect(chain).toMatchObject({
        name: 'otherchain',
        height: null, // -Infinity serialises to null
        best_apis: { rest: [], rpc: [] },
        proxy_status: { rest: false, rpc: false }
      })
    })

    it('returns an empty list when the registry is empty', async () => {
      await client.flushDb()
      await client.json.set('chain-registry:commit', '$', COMMIT)
      await client.json.set('chain-registry:repository', '$', { url: 'u', branch: 'b' })
      const res = await request('chains').get('/')
      expect(res.status).toBe(200)
      expect(res.body.chains).toEqual([])
    })

    it('errors when the repository commit is missing (current behaviour)', async () => {
      // Koa logs unhandled errors to stderr; capture it so the expected error isn't noise
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      await client.del('chain-registry:commit')
      const res = await request('chains').get('/')
      expect(res.status).toBe(500)
      expect(consoleError.mock.calls.flat().join(' ')).toMatch(/Cannot read properties of undefined \(reading 'author'\)/)
      consoleError.mockRestore()
    })
  })

  describe('GET /:chain', () => {
    it('returns the full chain merged with the summary', async () => {
      const res = await request('chains').get('/testchain')
      expect(res.status).toBe(200)
      expect(res.body.repository.commit).toBe(COMMIT.oid)
      expect(res.body.chain).toMatchObject({
        name: 'testchain',
        $schema: '../chain.schema.json',
        apis: chainJson('testchain').apis,
        codebase: chainJson('testchain').codebase,
        proxy_status: { rest: true, rpc: true }
      })
    })

    it('returns 404 for an unknown chain', async () => {
      const res = await request('chains').get('/missing')
      expect(res.status).toBe(404)
      expect(res.text).toBe('Not found')
    })
  })

  describe('GET /:chain/:dataset', () => {
    it('returns chain.json as stored in the registry', async () => {
      const res = await request('chains').get('/testchain/chain')
      expect(res.status).toBe(200)
      // Quirk: chain.js mutates the raw data with `name`, so it leaks into this dataset
      expect(res.body).toEqual({ ...chainJson('testchain'), name: 'testchain' })
    })

    it('accepts a .json extension', async () => {
      const res = await request('chains').get('/testchain/assetlist.json')
      expect(res.status).toBe(200)
      expect(res.body).toEqual(assetlistJson('testchain'))
    })

    it('does not expose the path dataset', async () => {
      const res = await request('chains').get('/testchain/path')
      expect(res.status).toBe(404)
    })

    it('returns 404 for an unknown dataset or chain', async () => {
      expect((await request('chains').get('/testchain/missing')).status).toBe(404)
      expect((await request('chains').get('/missing/chain')).status).toBe(404)
    })
  })
})
