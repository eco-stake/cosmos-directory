import { describe, it, expect } from 'vitest'
import Chain from '../../chains/chain.js'
import { chainJson, assetlistJson } from '../fixtures/index.js'

function build({ chain = {}, assetlist, params = {}, config = {} } = {}) {
  const data = { path: 'testchain', chain: chainJson('testchain', chain), assetlist: assetlist || assetlistJson('testchain') }
  return Chain({}, data, params, config)
}

describe('Chain', () => {
  it('exposes core attributes', () => {
    const chain = build()
    expect(chain).toMatchObject({
      path: 'testchain',
      chainId: 'testchain-1',
      name: 'testchain',
      prettyName: 'Testchain',
      prefix: 'test',
      consensusPrefix: 'testvalcons',
      denom: 'utestchain',
      symbol: 'TEST',
      decimals: 6,
      coingeckoId: 'testchain',
      website: 'https://testchain.example'
    })
  })

  it('merges config with monitor defaults', () => {
    const chain = build({ config: { consensusPrefix: 'custom', monitor: { slashes: false } } })
    expect(chain.consensusPrefix).toBe('custom')
    expect(chain.config.monitor).toEqual({ delegations: true, slashes: false, signing_info: true })
  })

  it('prefers assets from chain params over the assetlist', () => {
    const paramsAssets = assetlistJson('other').assets
    const chain = build({ params: { assets: paramsAssets } })
    expect(chain.denom).toBe('uother')
  })

  it('handles a missing assetlist', () => {
    const data = { path: 'testchain', chain: chainJson('testchain') }
    const chain = Chain({}, data, {}, {})
    expect(chain.assets).toEqual([])
    expect(chain.denom).toBeUndefined()
  })

  it('uses chain logos before the asset image', () => {
    expect(build().image).toBe('https://img.example/testchain.png')
    expect(build({ chain: { logo_URIs: { png: 'p', svg: 's' } } }).image).toBe('s')
  })

  it('returns registry api urls by type', () => {
    expect(build().apiUrls('rpc')).toEqual([{ address: 'https://rpc.testchain.example', provider: 'ecostake' }])
    expect(build({ chain: { apis: undefined } }).apiUrls('rest')).toEqual([])
  })

  it('returns service and private api urls from config', () => {
    const chain = build({ config: {
      serviceApis: [{ address: 'https://service' }],
      privateApis: { rest: [{ address: 'https://private' }] }
    } })
    expect(chain.apiUrls('service')).toEqual([{ address: 'https://service', service: true }])
    expect(chain.apiUrls('private-rest')).toEqual([{ address: 'https://private', private: true }])
    expect(chain.apiUrls('private-rpc')).toEqual([])
  })

  it('returns datasets but never path', () => {
    const chain = build()
    expect(chain.getDataset('chain').chain_id).toBe('testchain-1')
    expect(chain.getDataset('assetlist').assets).toHaveLength(1)
    expect(chain.getDataset('path')).toBeUndefined()
    expect(chain.getDataset('missing')).toBeUndefined()
  })

  it('derives the mintscan path from explorers', () => {
    expect(build({ chain: { explorers: [{ kind: 'mintscan', url: 'https://www.mintscan.io/cosmos' }] } }).mintscanPath()).toBe('cosmos')
    expect(build({ chain: { explorers: [] } }).mintscanPath()).toBe('testchain')
  })
})
