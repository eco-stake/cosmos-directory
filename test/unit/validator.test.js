import { describe, it, expect } from 'vitest'
import Chain from '../../chains/chain.js'
import { Validator } from '../../validators/validator.js'
import RegistryValidator from '../../validators/registryValidator.js'
import { chainJson, assetlistJson, onChainValidator, hexAddressFor, base64AddressFor, pubKey, block } from '../fixtures/index.js'
import { registryValidator } from '../helpers/seed.js'

const ADDRESS = 'testvaloper1abc'

function chain({ params = {}, config = {}, prices } = {}) {
  const assetlist = assetlistJson('testchain')
  if (prices) assetlist.assets[0].prices = prices
  return Chain({}, { path: 'testchain', chain: chainJson('testchain'), assetlist }, params, config)
}

describe('Validator', () => {
  it('derives addresses from the consensus pubkey', () => {
    const v = new Validator(chain(), onChainValidator(ADDRESS, 1))
    expect(v.hexAddress()).toBe(hexAddressFor(pubKey(1)))
    expect(v.hexAddress()).toMatch(/^[0-9A-F]{40}$/)
    expect(v.consensusAddress()).toMatch(/^testvalcons1/)
    expect(v.consensusAddress('custom')).toMatch(/^custom1/)
  })

  it('computes uptime from block signatures (hex and base64)', () => {
    const data = onChainValidator(ADDRESS, 1)
    const blocks = [
      block(10, [hexAddressFor(pubKey(1))]),
      block(9, [base64AddressFor(pubKey(1))]),
      block(8, ['OTHER']),
      block(7, [])
    ]
    const v = new Validator(chain(), data, blocks)
    expect(v.signedBlocks()).toHaveLength(2)
    expect(v.missedBlocks()).toHaveLength(2)
    expect(v.uptimePercentage()).toBe(0.5)
    expect(v.missedBlockPeriods()).toEqual([{ blocks: 4, missed: 2 }])
    expect(v.uptimePeriods()).toEqual([{ blocks: 4, uptime: 0.5 }])
  })

  it('includes a 100 block period when there are more than 200 blocks and slashing info', () => {
    const blocks = Array.from({ length: 201 }, (_, i) => block(1000 - i, [hexAddressFor(pubKey(1))]))
    const data = onChainValidator(ADDRESS, 1, { signing_info: { missed_blocks_counter: '5' } })
    const v = new Validator(chain({ params: { params: { slashing: { signed_blocks_window: '10000' } } } }), data, blocks)
    expect(v.missedBlockPeriods()).toEqual([
      { blocks: 100, missed: 0 },
      { blocks: 201, missed: 0 },
      { blocks: 10000, missed: 5 }
    ])
  })

  it('computes delegation values in display units and USD', () => {
    const data = onChainValidator(ADDRESS, 1, { delegations: { total_tokens: '2000000', total_count: 3 } })
    const v = new Validator(chain({ prices: { coingecko: { usd: 2 } } }), data)
    expect(v.delegations()).toEqual({ total_tokens: '2000000', total_count: 3, total_tokens_display: 2, total_usd: 4 })
  })

  it('returns raw delegations when there are no tokens', () => {
    expect(new Validator(chain(), onChainValidator(ADDRESS, 1)).delegations()).toEqual({})
  })

  it('merges registry data', () => {
    const registry = new RegistryValidator(registryValidator('val', [{ name: 'testchain', address: ADDRESS, restake: { address: 'test1bot' } }], { name: 'Val' }))
    const v = new Validator(chain(), onChainValidator(ADDRESS, 1), [], registry)
    expect(v).toMatchObject({ path: 'val', name: 'Val', restake: { address: 'test1bot' }, active: true })
    expect(v.commission.rate).toBe(0.05)
  })

  it('finds public and private nodes owned by the validator', () => {
    const registry = new RegistryValidator(registryValidator('ecostake', [{ name: 'testchain', address: ADDRESS }], { name: 'ECO Stake' }))
    const c = chain({ config: { privateApis: { rest: [{ address: 'https://p', provider: 'ecostake' }] } } })
    const v = new Validator(c, onChainValidator(ADDRESS, 1), [], registry)
    expect(v.publicNodes()).toEqual({ rpc: [{ address: 'https://rpc.testchain.example', provider: 'ecostake' }] })
    expect(v.privateNodes()).toEqual({ rest: true })
  })

  it('serialises to JSON', () => {
    const data = onChainValidator(ADDRESS, 1, { keybase_image: 'https://kb' })
    const json = new Validator(chain(), data, [block(1, [hexAddressFor(pubKey(1))])]).toJSON()
    expect(json).toMatchObject({
      address: ADDRESS,
      moniker: 'Validator 1',
      identity: 'ID1',
      active: true,
      image: 'https://kb',
      uptime: 1,
      missed_blocks: 0,
      hex_address: hexAddressFor(pubKey(1))
    })
    expect(Object.keys(json).sort()).toMatchSnapshot()
  })
})

describe('RegistryValidator', () => {
  it('totals USD and users across validators', () => {
    const registry = new RegistryValidator(registryValidator('val', [{ name: 'testchain', address: ADDRESS }]))
    const data = onChainValidator(ADDRESS, 1, { delegations: { total_tokens: '3000000', total_count: 4 } })
    registry.setValidator('testchain', new Validator(chain({ prices: { coingecko: { usd: 2 } } }), data))
    expect(registry.totalUSD()).toBe(6)
    expect(registry.totalUsers()).toBe(4)
  })

  it('returns datasets but never path', () => {
    const registry = new RegistryValidator(registryValidator('val', []))
    expect(registry.getDataset('profile')).toEqual({ name: 'val', identity: 'ID-val' })
    expect(registry.getDataset('path')).toBeUndefined()
  })

  it('serialises chains merged with validator data', () => {
    const registry = new RegistryValidator(registryValidator('val', [{ name: 'testchain', address: ADDRESS }]))
    registry.setValidator('testchain', new Validator(chain(), onChainValidator(ADDRESS, 1), [], registry))
    const json = registry.toJSON()
    expect(json.chains[0]).toMatchObject({ name: 'testchain', address: ADDRESS, moniker: 'Validator 1', path: 'testchain' })
    expect(json).toMatchObject({ path: 'val', name: 'val', total_usd: 0, total_users: 0 })
  })
})
