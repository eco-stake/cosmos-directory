import { describe, it, expect, beforeEach, vi } from 'vitest'
import ServicesMonitor from '../../services/servicesMonitor.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { getClient } from '../helpers/redis.js'
import { seedChain, seedHealth, seedChainValidators, seedChainParams, healthyUrl } from '../helpers/seed.js'
import { fakeNode } from '../helpers/fakeNode.js'
import { onChainValidator } from '../fixtures/index.js'

const ADDRESS = 'testvaloper1a'

describe('ServicesMonitor', () => {
  let client, node, coingecko

  async function chains(config = {}) {
    return ChainRegistry(client, { config }).getChains()
  }

  beforeEach(async () => {
    client = await getClient()
    await seedChain(client, 'testchain')
    await seedChainValidators(client, 'testchain', [onChainValidator(ADDRESS, 1, { tokens: '1234' })])
    node = await fakeNode({
      [`/cosmos/staking/v1beta1/validators/${ADDRESS}/delegations`]: { body: { delegation_responses: [], pagination: { total: '42' } } },
      [`/cosmos/distribution/v1beta1/validators/${ADDRESS}/slashes`]: (req, res) => {
        const page2 = req.url.includes('pagination.key=next')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(page2
          ? { slashes: [{ validator_period: '2' }], pagination: { next_key: null } }
          : { slashes: [{ validator_period: '1' }], pagination: { next_key: 'next' } }))
      }
    })
    await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url, { blockHeight: 5000 })] })
    coingecko = await fakeNode({ '/api/v3/simple/price': { body: { testchain: { usd: 1.23 } } } })
    vi.stubEnv('COINGECKO_URL', coingecko.url)
  })

  // A fake GraphQL endpoint answering by query content
  async function fakeStakingRewards({ assets = [], rewardOptions = [] } = {}) {
    const server = await fakeNode({
      '/public/query': (req, res, body) => {
        const { query } = JSON.parse(body)
        const data = query.includes('rewardOptions') ? { rewardOptions } : { assets }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data }))
      }
    })
    vi.stubEnv('STAKING_REWARDS_URL', server.url)
    return server
  }

  it('stores delegations, slashes and coingecko prices', async () => {
    await ServicesMonitor().refreshServices(client, await chains())

    const { validators } = await client.json.get('validators:testchain')
    expect(validators[ADDRESS].delegations).toEqual({ total_tokens: '1234', total_count: 42 })
    expect(validators[ADDRESS].slashes).toEqual([{ validator_period: '1' }, { validator_period: '2' }])
    const slashRequest = node.requestsTo(`/cosmos/distribution/v1beta1/validators/${ADDRESS}/slashes`)[0]
    expect(slashRequest.query).toBe('?pagination.limit=100&ending_height=5000')
    const delegationRequest = node.requestsTo(`/cosmos/staking/v1beta1/validators/${ADDRESS}/delegations`)[0]
    expect(delegationRequest.query).toBe('?pagination.limit=1&pagination.count_total=true')

    expect(coingecko.requests.map(r => r.query)).toEqual(['?ids=testchain&vs_currencies=usd'])
    expect((await client.json.get('chains:testchain')).prices).toEqual({ coingecko: { testchain: { usd: 1.23 } } })
  })

  it('removes the legacy services.coingecko data', async () => {
    await seedChainParams(client, 'testchain', { params: { kept: true }, services: { coingecko: { old: true } } })
    await ServicesMonitor().refreshServices(client, await chains())
    expect((await client.json.get('chains:testchain')).services).toEqual({})
    expect((await client.json.get('chains:testchain')).params).toEqual({ kept: true })
  })

  it('respects monitor config for delegations and slashes', async () => {
    await ServicesMonitor().refreshServices(client, await chains({ testchain: { monitor: { delegations: false, slashes: false } } }))
    const { validators } = await client.json.get('validators:testchain')
    expect(validators[ADDRESS].delegations).toEqual({ total_tokens: '1234' })
    expect(validators[ADDRESS].slashes).toBeNull()
    expect(node.requests).toHaveLength(0)
  })

  it('keeps the previous delegation count when the endpoint 404s', async () => {
    delete node.routes[`/cosmos/staking/v1beta1/validators/${ADDRESS}/delegations`]
    await seedChainValidators(client, 'testchain', [onChainValidator(ADDRESS, 1, { tokens: '1234', delegations: { total_count: 7 } })])
    await ServicesMonitor().refreshServices(client, await chains())
    const { validators } = await client.json.get('validators:testchain')
    expect(validators[ADDRESS].delegations).toEqual({ total_tokens: '1234', total_count: 7 })
  })

  it('does not call staking rewards without a key', async () => {
    const stakingRewards = await fakeStakingRewards()
    await ServicesMonitor().refreshServices(client, await chains())
    expect(stakingRewards.requests).toHaveLength(0)
  })

  it('updates staking rewards data when a key is configured', async () => {
    const stakingRewards = await fakeStakingRewards({
      assets: [{ name: 'Test', slug: 'test-slug', symbol: 'TEST' }],
      rewardOptions: [{
        providers: [{ name: 'Provider', isVerified: true, slug: 'provider' }],
        validators: [{ address: ADDRESS }]
      }]
    })

    await ServicesMonitor().refreshServices(client, await chains(), 'secret')

    expect(stakingRewards.requests).toHaveLength(2)
    expect(stakingRewards.requests.every(r => r.headers['x-api-key'] === 'secret')).toBe(true)
    expect(JSON.parse(stakingRewards.requests[1].body).query).toContain('slugs: ["test-slug"]')
    const chainData = await client.json.get('chains:testchain')
    expect(chainData.services).toEqual({ staking_rewards: { name: 'Test', slug: 'test-slug', symbol: 'TEST' } })
    const { validators } = await client.json.get('validators:testchain')
    expect(validators[ADDRESS].services).toEqual({ staking_rewards: { name: 'Provider', verified: true, slug: 'provider' } })
  })

  it('removes staking rewards data when the asset is no longer listed', async () => {
    await seedChainParams(client, 'testchain', { services: { staking_rewards: { slug: 'old' } } })
    await seedChainValidators(client, 'testchain', [onChainValidator(ADDRESS, 1, { services: { staking_rewards: { slug: 'old' } } })])
    await fakeStakingRewards({ assets: [] })

    await ServicesMonitor().refreshServices(client, await chains(), 'secret')

    // only the staking_rewards paths are deleted, not the whole documents
    const chainData = await client.json.get('chains:testchain')
    expect(chainData.services).toEqual({})
    expect(chainData.prices).toEqual({ coingecko: { testchain: { usd: 1.23 } } })
    const { validators } = await client.json.get('validators:testchain')
    expect(validators[ADDRESS].services).toEqual({})
    expect(validators[ADDRESS].operator_address).toBe(ADDRESS)
  })
})
