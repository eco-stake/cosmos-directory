import { describe, it, expect, beforeEach } from 'vitest'
import ChainMonitor from '../../chains/chainMonitor.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { getClient } from '../helpers/redis.js'
import { seedChainRegistry, seedHealth, seedChainParams, healthyUrl } from '../helpers/seed.js'
import { fakeNode, restBlock, restNodeInfo } from '../helpers/fakeNode.js'
import { chainJson, assetlistJson } from '../fixtures/index.js'

const TM = '/cosmos/base/tendermint/v1beta1'

function chainRoutes() {
  const now = Date.now()
  return {
    [`${TM}/blocks/latest`]: { body: restBlock({ height: 2000, time: new Date(now).toISOString() }) },
    [`${TM}/blocks/1000`]: { body: restBlock({ height: 1000, time: new Date(now - 6000 * 1000).toISOString() }) },
    '/cosmos/authz/v1beta1/grants': { status: 400, body: { code: 3 } },
    '/cosmos/staking/v1beta1/params': { body: { params: { unbonding_time: '1814400s', max_validators: 150, bond_denom: 'utestchain' } } },
    '/cosmos/staking/v1beta1/pool': { body: { pool: { bonded_tokens: '500000', not_bonded_tokens: '1' } } },
    '/cosmos/slashing/v1beta1/params': { body: { params: { signed_blocks_window: '10000' } } },
    '/cosmos/bank/v1beta1/supply/utestchain': { body: { amount: { denom: 'utestchain', amount: '1000000' } } },
    '/cosmos/mint/v1beta1/params': { body: { params: { blocks_per_year: '5256000', mint_denom: 'utestchain' } } },
    '/cosmos/mint/v1beta1/inflation': { body: { inflation: '0.100000000000000000' } },
    '/cosmos/distribution/v1beta1/params': { body: { params: { community_tax: '0.020000000000000000' } } },
    '/cosmos/mint/v1beta1/annual_provisions': { body: { annual_provisions: '100000.000000000000000000' } }
  }
}

describe('ChainMonitor', () => {
  let client

  beforeEach(async () => {
    client = await getClient()
  })

  async function chains() {
    return ChainRegistry(client, { config: {} }).getChains()
  }

  describe('refreshAssets', () => {
    beforeEach(async () => {
      const ibcAsset = {
        description: 'IBC test',
        denom_units: [{ denom: 'ibc/ABC', exponent: 0 }, { denom: 'testchain', exponent: 6 }],
        base: 'ibc/ABC',
        display: 'testchain',
        symbol: 'TEST',
        traces: [{ type: 'ibc', counterparty: { chain_name: 'testchain', base_denom: 'utestchain' } }]
      }
      const other = assetlistJson('otherchain')
      other.assets.push(ibcAsset)
      await seedChainRegistry(client, {
        testchain: { chain: chainJson('testchain'), assetlist: assetlistJson('testchain') },
        otherchain: { chain: chainJson('otherchain'), assetlist: other }
      })
      await seedChainParams(client, 'testchain', { prices: { coingecko: { testchain: { usd: 2 } } } })
      await seedChainParams(client, 'otherchain', { params: { existing: true } })
    })

    it('stores assets with prices and resolves IBC assets from their source chain', async () => {
      await ChainMonitor().refreshAssets(client, await chains())

      const testchain = await client.json.get('chains:testchain')
      expect(testchain).toMatchObject({ chainId: 'testchain-1', prices: { coingecko: { testchain: { usd: 2 } } } })
      expect(testchain.lastUpdated).toBeTypeOf('number')
      expect(testchain.assets[0]).toMatchObject({ base: 'utestchain', prices: { coingecko: { usd: 2 } } })

      const otherchain = await client.json.get('chains:otherchain')
      expect(otherchain.params).toEqual({ existing: true })
      expect(otherchain.assets[0].prices).toBeUndefined()
      expect(otherchain.assets[1]).toMatchObject({ base: 'ibc/ABC', coingecko_id: 'testchain', prices: { coingecko: { usd: 2 } } })
    })

    it('handles an IBC trace to an unknown denom without affecting other chains', async () => {
      const other = assetlistJson('otherchain')
      other.assets[0].coingecko_id = 'own-id'
      other.assets[0].traces = [{ type: 'ibc', counterparty: { chain_name: 'testchain', base_denom: 'unknown' } }]
      await client.json.set('chain-registry:otherchain', '$.assetlist', other)

      await ChainMonitor().refreshAssets(client, await chains())

      const otherchain = await client.json.get('chains:otherchain')
      expect(otherchain.assets[0].coingecko_id).toBe('own-id')
      expect(otherchain.assets[0].prices).toBeUndefined()
      expect((await client.json.get('chains:testchain')).assets[0].prices).toEqual({ coingecko: { usd: 2 } })
    })

    it('handles an IBC trace to an unknown chain', async () => {
      const other = assetlistJson('otherchain')
      other.assets[0].traces = [{ type: 'ibc', counterparty: { chain_name: 'missing', base_denom: 'umissing' } }]
      await client.json.set('chain-registry:otherchain', '$.assetlist', other)

      await ChainMonitor().refreshAssets(client, await chains())

      expect((await client.json.get('chains:otherchain')).assets[0]).toMatchObject({ coingecko_id: 'otherchain' })
    })
  })

  describe('refreshChains', () => {
    let node

    beforeEach(async () => {
      await seedChainRegistry(client, { testchain: { chain: chainJson('testchain'), assetlist: assetlistJson('testchain') } })
      node = await fakeNode(chainRoutes())
      await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url)] })
    })

    it('stores chain params', async () => {
      await ChainMonitor().refreshChains(client, await chains())
      const { params, chainId, lastUpdated } = await client.json.get('chains:testchain')
      expect(chainId).toBe('testchain-1')
      expect(lastUpdated).toBeTypeOf('number')
      expect(params).toEqual({
        authz: true,
        actual_block_time: 6,
        actual_blocks_per_year: 5256000,
        current_block_height: '2000',
        unbonding_time: 1814400,
        max_validators: 150,
        bonded_tokens: '500000',
        staking: { unbonding_time: '1814400s', max_validators: 150, bond_denom: 'utestchain' },
        slashing: { signed_blocks_window: '10000' },
        total_supply: '1000000',
        bonded_ratio: 0.5,
        blocks_per_year: 5256000,
        block_time: (365.3 * 24 * 60 * 60) / 5256000,
        base_inflation: 0.1,
        mint: { blocks_per_year: '5256000', mint_denom: 'utestchain' },
        community_tax: 0.02,
        distribution: { community_tax: '0.020000000000000000' },
        annual_provision: '100000',
        estimated_apr: expect.closeTo(0.196, 10),
        calculated_apr: expect.closeTo(0.196, 10)
      })
    })

    it('detects authz being unsupported', async () => {
      node.routes['/cosmos/authz/v1beta1/grants'] = { status: 501, body: {} }
      await ChainMonitor().refreshChains(client, await chains())
      expect((await client.json.get('chains:testchain')).params.authz).toBe(false)
    })

    it('falls back to the legacy annual provisions endpoint', async () => {
      delete node.routes['/cosmos/mint/v1beta1/annual_provisions']
      node.routes['/minting/annual-provisions'] = { body: { result: '50000' } }
      await ChainMonitor().refreshChains(client, await chains())
      expect((await client.json.get('chains:testchain')).params.annual_provision).toBe('50000')
    })

    it('keeps existing params when individual checks fail', async () => {
      await seedChainParams(client, 'testchain', { params: { max_validators: 100, old_param: 1 } })
      node.routes = { [`${TM}/blocks/latest`]: chainRoutes()[`${TM}/blocks/latest`] }
      await ChainMonitor().refreshChains(client, await chains())
      expect((await client.json.get('chains:testchain')).params).toEqual({ max_validators: 100, old_param: 1 })
    })

    it('does nothing without an available API', async () => {
      await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url, { available: false })] })
      await ChainMonitor().refreshChains(client, await chains())
      expect(await client.json.get('chains:testchain')).toBeNull()
      expect(node.requests).toHaveLength(0)
    })

    it('stores the lowest version reported by rest nodes', async () => {
      const second = await fakeNode()
      node.routes[`${TM}/node_info`] = { body: restNodeInfo('on', { version: '0.37.2', appVersion: '1.2.0', sdkVersion: '0.47.5' }) }
      second.routes[`${TM}/node_info`] = { body: restNodeInfo('on', { version: '0.37.1', appVersion: '1.10.0', sdkVersion: '0.47.4' }) }
      await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url)], 'private-rest': [healthyUrl(second.url)] })

      await ChainMonitor().refreshChains(client, await chains())
      expect((await client.json.get('chains:testchain')).versions).toEqual({
        application_version: '1.2.0',
        cosmos_sdk_version: '0.47.4',
        tendermint_version: '0.37.1'
      })
    })

    it('keeps the current versions when nodes do not respond', async () => {
      await seedChainParams(client, 'testchain', { versions: { application_version: '0.9.0' } })
      await ChainMonitor().refreshChains(client, await chains())
      expect((await client.json.get('chains:testchain')).versions).toEqual({ application_version: '0.9.0' })
    })
  })
})
