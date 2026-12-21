import { describe, it, expect, beforeEach } from 'vitest'
import { request } from '../helpers/app.js'
import { getClient } from '../helpers/redis.js'
import {
  seedChainRegistry, seedChainParams, seedValidatorRegistry, seedChainValidators, seedBlocks, registryValidator
} from '../helpers/seed.js'
import { chainJson, assetlistJson, onChainValidator, hexAddressFor, pubKey, block, COMMIT } from '../fixtures/index.js'

const ECO_TEST = 'testvaloper1eco'
const ECO_OTHER = 'othevaloper1eco'
const UNREGISTERED = 'testvaloper1unregistered'

const byAddress = (a, b) => (a.address || a.operator_address).localeCompare(b.address || b.operator_address)

describe('validators API', () => {
  let client

  beforeEach(async () => {
    client = await getClient()
    await seedChainRegistry(client, {
      testchain: { chain: chainJson('testchain'), assetlist: assetlistJson('testchain') },
      otherchain: { chain: chainJson('otherchain'), assetlist: assetlistJson('otherchain') }
    })
    // ChainMonitor.refreshAssets stores assets with prices, which is what USD values use
    const assets = assetlistJson('testchain').assets.map(a => ({ ...a, prices: { coingecko: { usd: 2 } } }))
    await seedChainParams(client, 'testchain', {
      assets,
      prices: { coingecko: { testchain: { usd: 2 } } },
      services: { staking_rewards: { slug: 'test-slug' } }
    })
    await seedValidatorRegistry(client, [
      registryValidator('ecostake', [
        { name: 'testchain', address: ECO_TEST, restake: { address: 'test1bot', run_time: '21:00', minimum_reward: 1000 } },
        { name: 'otherchain', address: ECO_OTHER },
        { name: 'unknownchain', address: 'unknownvaloper1' }
      ], { name: 'ECO Stake' }),
      registryValidator('lonely', [{ name: 'unknownchain', address: 'unknownvaloper2' }])
    ])
    await seedChainValidators(client, 'testchain', [
      onChainValidator(ECO_TEST, 1, { delegations: { total_tokens: '5000000', total_count: 10 }, slashes: [] }),
      onChainValidator(UNREGISTERED, 2, { status: 'BOND_STATUS_UNBONDED' })
    ])
    await seedChainValidators(client, 'otherchain', [onChainValidator(ECO_OTHER, 3)])
    await seedBlocks(client, 'testchain', [
      block(100, [hexAddressFor(pubKey(1))]),
      block(99, []),
      block(98, [hexAddressFor(pubKey(1)), hexAddressFor(pubKey(2))])
    ])
  })

  describe('GET /', () => {
    it('lists registry validators decorated with on-chain data', async () => {
      const res = await request('validators').get('/')
      expect(res.status).toBe(200)
      expect(res.body.repository).toEqual({
        url: 'https://github.com/eco-stake/validator-registry', branch: 'master',
        commit: COMMIT.oid, timestamp: COMMIT.commit.author.timestamp
      })
      expect(res.body.validators.map(v => v.path).sort()).toEqual(['ecostake', 'lonely'])

      const eco = res.body.validators.find(v => v.path === 'ecostake')
      expect(eco).toMatchObject({ name: 'ECO Stake', identity: 'ID-ecostake', total_users: 10, total_usd: 10 })
      const testchain = eco.chains.find(c => c.name === 'testchain')
      expect(testchain).toEqual({
        name: 'testchain',
        moniker: 'Validator 1',
        identity: 'ID1',
        address: ECO_TEST,
        active: true,
        jailed: false,
        status: 'BOND_STATUS_BONDED',
        delegations: { total_tokens: '5000000', total_count: 10, total_tokens_display: 5, total_usd: 10 },
        description: onChainValidator(ECO_TEST, 1).description,
        commission: { rate: 0.05 },
        rank: 1,
        slashes: [],
        restake: { address: 'test1bot', run_time: '21:00', minimum_reward: 1000 },
        // blocks are not loaded for the list endpoint
        missed_blocks_periods: []
      })
      // chain in the registry but not in chain-registry keeps registry data only
      expect(eco.chains.find(c => c.name === 'unknownchain')).toEqual({ name: 'unknownchain', address: 'unknownvaloper1' })
    })
  })

  it('omits commit details when the repository commit is missing', async () => {
    await client.del('validator-registry:commit')
    for (const path of ['/', '/registry', '/ecostake']) {
      const res = await request('validators').get(path)
      expect(res.status).toBe(200)
      expect(res.body.repository).toEqual({ url: 'https://github.com/eco-stake/validator-registry', branch: 'master' })
    }
  })

  describe('GET /registry', () => {
    it('lists registry validators without on-chain data', async () => {
      const res = await request('validators').get('/registry')
      expect(res.status).toBe(200)
      const eco = res.body.validators.find(v => v.path === 'ecostake')
      expect(eco.chains[0]).toEqual({
        name: 'testchain', address: ECO_TEST,
        restake: { address: 'test1bot', run_time: '21:00', minimum_reward: 1000 }
      })
      expect(eco.profile).toEqual({ name: 'ECO Stake', identity: 'ID-ecostake' })
    })
  })

  describe('GET /chains/:chain', () => {
    it('lists all on-chain validators decorated with registry data and uptime', async () => {
      const res = await request('validators').get('/chains/testchain')
      expect(res.status).toBe(200)
      expect(res.body.name).toBe('testchain')
      const [eco, unregistered] = res.body.validators.sort(byAddress)
      expect(eco).toMatchObject({
        path: 'ecostake',
        name: 'ECO Stake',
        address: ECO_TEST,
        operator_address: ECO_TEST,
        restake: { address: 'test1bot' },
        uptime: 2 / 3,
        missed_blocks: 1,
        missed_blocks_periods: [{ blocks: 3, missed: 1 }],
        hex_address: hexAddressFor(pubKey(1))
      })
      expect(unregistered).toMatchObject({ address: UNREGISTERED, active: false, uptime: 1 / 3 })
      expect(unregistered.path).toBeUndefined()
    })

    it('returns an empty list when the chain has no validators', async () => {
      await client.del('validators:testchain')
      const res = await request('validators').get('/chains/testchain')
      expect(res.body).toEqual({ name: 'testchain', validators: [] })
    })

    it('returns 404 for an unknown chain', async () => {
      expect((await request('validators').get('/chains/missing')).status).toBe(404)
    })
  })

  describe('GET /chains/:chain/:address', () => {
    it('returns one validator', async () => {
      const res = await request('validators').get(`/chains/testchain/${ECO_TEST}`)
      expect(res.status).toBe(200)
      expect(res.body.name).toBe('testchain')
      expect(res.body.validator).toMatchObject({ path: 'ecostake', address: ECO_TEST, missed_blocks: 1 })
    })

    it('returns 404 for an unknown address', async () => {
      const res = await request('validators').get('/chains/testchain/nope')
      expect(res.status).toBe(404)
      expect(res.text).toBe('Not found')
    })

    it('returns 404 for an unknown chain', async () => {
      expect((await request('validators').get(`/chains/missing/${ECO_TEST}`)).status).toBe(404)
    })
  })

  describe('GET /:validator', () => {
    it('returns the registry validator with on-chain data for every chain', async () => {
      const res = await request('validators').get('/ecostake')
      expect(res.status).toBe(200)
      expect(res.body.repository.commit).toBe(COMMIT.oid)
      const { validator } = res.body
      expect(validator).toMatchObject({ path: 'ecostake', name: 'ECO Stake', total_usd: 10, total_users: 10 })
      expect(validator.chains.find(c => c.name === 'testchain')).toMatchObject({
        address: ECO_TEST, moniker: 'Validator 1', missed_blocks: 1, path: 'testchain'
      })
      expect(validator.chains.find(c => c.name === 'otherchain')).toMatchObject({ address: ECO_OTHER, moniker: 'Validator 3' })
    })

    it('skips registry chains whose address is not on chain', async () => {
      await seedChainValidators(client, 'otherchain', [onChainValidator('othevaloper1someoneelse', 4)])
      const res = await request('validators').get('/ecostake')
      expect(res.status).toBe(200)
      expect(res.body.validator.chains.find(c => c.name === 'otherchain')).toEqual({ name: 'otherchain', address: ECO_OTHER })
    })

    it('returns 404 for an unknown validator', async () => {
      expect((await request('validators').get('/missing')).status).toBe(404)
    })
  })

  describe('GET /:validator/staking-rewards', () => {
    it('returns the staking rewards summary', async () => {
      const res = await request('validators').get('/ecostake/staking-rewards')
      expect(res.status).toBe(200)
      expect(res.body.name).toBe('ECO Stake')
      expect(res.body.balanceUsd).toBe(10)
      expect(res.body.users).toBe(10)
      const testchain = res.body.supportedAssets.find(a => a.name === 'Testchain')
      expect(testchain).toEqual({
        name: 'Testchain',
        slug: 'test-slug',
        balanceTokenTotal: 5,
        balanceUsdTotal: 10,
        usersTotal: 10,
        feeTotal: 0.05,
        nodes: [{ address: ECO_TEST, fee: 0.05, slashes: [], users: 10, balanceUsd: 10, balanceToken: 5 }]
      })
      // falls back to the coingecko id for the slug
      expect(res.body.supportedAssets.find(a => a.name === 'Otherchain').slug).toBe('otherchain')
    })

    it('returns 404 for an unknown validator', async () => {
      expect((await request('validators').get('/missing/staking-rewards')).status).toBe(404)
    })
  })

  describe('GET /:validator/:dataset', () => {
    it('returns registry files as stored', async () => {
      const profile = await request('validators').get('/ecostake/profile')
      expect(profile.body).toEqual({ name: 'ECO Stake', identity: 'ID-ecostake' })
      const chains = await request('validators').get('/ecostake/chains.json')
      expect(chains.body.chains).toHaveLength(3)
    })

    it('returns 404 for path, unknown datasets and unknown validators', async () => {
      expect((await request('validators').get('/ecostake/path')).status).toBe(404)
      expect((await request('validators').get('/ecostake/missing')).status).toBe(404)
      expect((await request('validators').get('/missing/profile')).status).toBe(404)
    })
  })
})
