import { describe, it, expect, beforeEach, vi } from 'vitest'
import ValidatorMonitor from '../../validators/validatorMonitor.js'
import ValidatorImageMonitor from '../../validators/validatorImageMonitor.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { Validator } from '../../validators/validator.js'
import { getClient } from '../helpers/redis.js'
import { seedChain, seedHealth, seedChainValidators, healthyUrl } from '../helpers/seed.js'
import { fakeNode } from '../helpers/fakeNode.js'
import { onChainValidator } from '../fixtures/index.js'

const VALIDATORS = '/cosmos/staking/v1beta1/validators'

describe('ValidatorMonitor', () => {
  let client, node, chains
  const bonded1 = onChainValidator('testvaloper1a', 1, { tokens: '100', rank: undefined })
  const bonded2 = onChainValidator('testvaloper1b', 2, { tokens: '300', rank: undefined })
  const unbonded = onChainValidator('testvaloper1c', 3, { tokens: '500', status: 'BOND_STATUS_UNBONDED', rank: undefined })

  async function loadChains(config = {}) {
    chains = await ChainRegistry(client, { config }).getChains()
    return chains
  }

  beforeEach(async () => {
    client = await getClient()
    await seedChain(client, 'testchain')
    node = await fakeNode({
      [VALIDATORS]: (req, res) => {
        const page2 = req.url.includes('pagination.key=next')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(page2
          ? { validators: [unbonded], pagination: { next_key: null } }
          : { validators: [bonded1, bonded2], pagination: { next_key: 'next' } }))
      }
    })
    await seedHealth(client, 'testchain', { rest: [healthyUrl(node.url)] })
    await loadChains()
    const consensus = (v) => new Validator(chains[0], v).consensusAddress()
    node.routes[`/cosmos/slashing/v1beta1/signing_infos/${consensus(bonded1)}`] = { body: { val_signing_info: { missed_blocks_counter: '7' } } }
    node.routes[`/cosmos/slashing/v1beta1/signing_infos/${consensus(bonded2)}`] = { status: 404, body: {} }
  })

  it('stores all pages of validators with rank and signing info', async () => {
    await ValidatorMonitor().refreshValidators(client, chains)
    const data = await client.json.get('validators:testchain')
    expect(data.chainId).toBe('testchain-1')
    expect(data.lastUpdated).toBeTypeOf('number')
    expect(Object.keys(data.validators).sort()).toEqual(['testvaloper1a', 'testvaloper1b', 'testvaloper1c'])
    // a 404 signing info lookup leaves the previous value (none here)
    expect(data.validators.testvaloper1b.rank).toBe(1)
    expect(data.validators.testvaloper1b.signing_info).toBeUndefined()
    expect(data.validators.testvaloper1a).toMatchObject({ rank: 2, signing_info: { missed_blocks_counter: '7' } })
    // unbonded validators rank after bonded regardless of tokens
    expect(data.validators.testvaloper1c.rank).toBe(3)
    expect(node.requestsTo(VALIDATORS).map(r => r.query)).toEqual([
      '?pagination.limit=100',
      '?pagination.limit=100&pagination.key=next'
    ])
  })

  it('keeps existing data such as delegations and images', async () => {
    await seedChainValidators(client, 'testchain', [{ ...bonded1, delegations: { total_count: 5 }, keybase_image: 'img' }])
    await ValidatorMonitor().refreshValidators(client, chains)
    const data = await client.json.get('validators:testchain')
    expect(data.validators.testvaloper1a).toMatchObject({ delegations: { total_count: 5 }, keybase_image: 'img' })
  })

  it('skips signing info when disabled in config', async () => {
    await loadChains({ testchain: { monitor: { signing_info: false } } })
    await ValidatorMonitor().refreshValidators(client, chains)
    const data = await client.json.get('validators:testchain')
    expect(data.validators.testvaloper1a.signing_info).toBeUndefined()
    expect(node.requests.filter(r => r.path.includes('signing_infos'))).toHaveLength(0)
  })

  it('leaves existing data when there is no API available', async () => {
    await seedChainValidators(client, 'testchain', [bonded1])
    await seedHealth(client, 'testchain', {})
    await ValidatorMonitor().refreshValidators(client, await loadChains())
    expect(Object.keys((await client.json.get('validators:testchain')).validators)).toEqual(['testvaloper1a'])
  })
})

describe('ValidatorImageMonitor', () => {
  it('stores mintscan and keybase images', async () => {
    const client = await getClient()
    await seedChain(client, 'testchain')
    await seedChainValidators(client, 'testchain', [
      onChainValidator('testvaloper1a', 1),
      onChainValidator('testvaloper1b', 2, { description: { moniker: 'No identity' } })
    ])
    const github = await fakeNode({
      '/cosmostation/chainlist/main/chain/testchain/moniker/testvaloper1a.png': { body: 'png' }
    })
    const keybase = await fakeNode({
      '/_/api/1.0/user/lookup.json': { body: { them: [{ pictures: { primary: { url: 'https://keybase/img.jpg' } } }] } }
    })
    vi.stubEnv('MINTSCAN_IMAGE_URL', github.url)
    vi.stubEnv('KEYBASE_URL', keybase.url)

    const chains = await ChainRegistry(client, { config: {} }).getChains()
    await ValidatorImageMonitor().refreshValidatorImages(client, chains)

    const { validators } = await client.json.get('validators:testchain')
    expect(validators.testvaloper1a).toMatchObject({
      mintscan_image: `${github.url}/cosmostation/chainlist/main/chain/testchain/moniker/testvaloper1a.png`,
      keybase_image: 'https://keybase/img.jpg'
    })
    expect(validators.testvaloper1b.mintscan_image).toBeUndefined()
    expect(validators.testvaloper1b.keybase_image).toBeUndefined()
    expect(github.requests.map(r => r.path).sort()).toEqual([
      '/cosmostation/chainlist/main/chain/testchain/moniker/testvaloper1a.png',
      '/cosmostation/chainlist/main/chain/testchain/moniker/testvaloper1b.png'
    ])
    expect(keybase.requests.map(r => r.query)).toEqual(['?fields=pictures&key_suffix=ID1'])
  })
})
