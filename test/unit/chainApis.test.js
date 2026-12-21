import { describe, it, expect } from 'vitest'
import ChainApis from '../../chains/chainApis.js'
import { healthyUrl } from '../helpers/seed.js'

function health(byType) {
  return Object.fromEntries(Object.entries(byType).map(([type, urls]) => [
    type, Object.fromEntries(urls.map(u => [u.url.address, u]))
  ]))
}

describe('ChainApis', () => {
  describe('bestAddress', () => {
    it('returns undefined when there are no urls', () => {
      expect(ChainApis({}).bestAddress('rest')).toBeUndefined()
    })

    it('ignores unavailable urls', () => {
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://a', { available: false }),
        healthyUrl('https://b')
      ] }))
      expect(apis.bestAddress('rest')).toBe('https://b/')
    })

    it('prefers finalAddress over the registry address', () => {
      const apis = ChainApis(health({ rest: [healthyUrl('https://a', { finalAddress: 'https://redirected/' })] }))
      expect(apis.bestAddress('rest')).toBe('https://redirected/')
    })

    it('falls back to the registry address when there is no finalAddress', () => {
      const apis = ChainApis(health({ rest: [healthyUrl('https://a', { finalAddress: undefined })] }))
      expect(apis.bestAddress('rest')).toBe('https://a')
    })

    it('excludes nodes more than 10 blocks behind the best height', () => {
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://behind', { blockHeight: 989 }),
        healthyUrl('https://best', { blockHeight: 1000 })
      ] }))
      for (let i = 0; i < 20; i++) expect(apis.bestAddress('rest')).toBe('https://best/')
    })

    it('keeps nodes within 10 blocks of the best height', () => {
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://close', { blockHeight: 990 }),
        healthyUrl('https://best', { blockHeight: 1000 })
      ] }))
      expect(apis.bestUrls('rest').map(u => u.address).sort()).toEqual(['https://best/', 'https://close/'])
    })

    it('excludes nodes without a block height or response time', () => {
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://noheight', { blockHeight: 0 }),
        healthyUrl('https://notime', { responseTime: undefined }),
        healthyUrl('https://ok')
      ] }))
      expect(apis.bestUrls('rest').map(u => u.address)).toEqual(['https://ok/'])
    })

    it('excludes nodes more than 1s slower than the fastest', () => {
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://slow', { responseTime: 1201 }),
        healthyUrl('https://ok', { responseTime: 1100 }),
        healthyUrl('https://fast', { responseTime: 200 })
      ] }))
      expect(apis.bestUrls('rest').map(u => u.address)).toEqual(['https://fast/', 'https://ok/'])
    })

    it('excludes nodes with errors much more recent than the best node', () => {
      const now = Date.now()
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://recent-error', { lastErrorAt: now - 1000 }),
        healthyUrl('https://old-error', { lastErrorAt: now - 30 * 60 * 1000 }),
      ] }))
      expect(apis.bestUrls('rest').map(u => u.address)).toEqual(['https://old-error/'])
    })

    it('ignores errors older than an hour', () => {
      const now = Date.now()
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://a', { lastErrorAt: now - 2 * 60 * 60 * 1000 }),
        healthyUrl('https://b')
      ] }))
      expect(apis.bestUrls('rest')).toHaveLength(2)
    })

    it('excludes rate limited nodes when others are available', () => {
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://limited', { rateLimited: true, responseTime: 10 }),
        healthyUrl('https://ok')
      ] }))
      for (let i = 0; i < 20; i++) expect(apis.bestAddress('rest')).toBe('https://ok/')
    })

    it('uses rate limited nodes when nothing else is available', () => {
      const apis = ChainApis(health({ rest: [healthyUrl('https://limited', { rateLimited: true })] }))
      expect(apis.bestAddress('rest')).toBe('https://limited/')
    })

    it('includes private nodes for rpc and rest', () => {
      const apis = ChainApis(health({
        rest: [healthyUrl('https://public', { available: false })],
        'private-rest': [healthyUrl('https://private')]
      }))
      expect(apis.bestAddress('rest')).toBe('https://private/')
    })

    it('does not include private nodes in bestUrls', () => {
      const apis = ChainApis(health({ 'private-rest': [healthyUrl('https://private')] }))
      expect(apis.bestUrls('rest')).toEqual([])
    })

    describe('requireTxIndex', () => {
      const apis = ChainApis(health({ rpc: [
        healthyUrl('https://indexed', { txIndex: true }),
        healthyUrl('https://off', { txIndex: false }),
        healthyUrl('https://unknown')
      ] }))

      it('only returns nodes with txIndex true', () => {
        for (let i = 0; i < 20; i++) {
          expect(apis.bestAddress('rpc', { requireTxIndex: true })).toBe('https://indexed/')
        }
      })

      it('returns any node when not required', () => {
        const seen = new Set()
        for (let i = 0; i < 100; i++) seen.add(apis.bestAddress('rpc'))
        expect(seen.size).toBe(3)
      })

      it('returns undefined when no node has txIndex', () => {
        const none = ChainApis(health({ rpc: [healthyUrl('https://off', { txIndex: false })] }))
        expect(none.bestAddress('rpc', { requireTxIndex: true })).toBeUndefined()
      })
    })
  })

  describe('bestServiceAddress', () => {
    it('prefers service apis', () => {
      const apis = ChainApis(health({
        service: [healthyUrl('https://service')],
        rest: [healthyUrl('https://rest')]
      }))
      expect(apis.bestServiceAddress()).toBe('https://service/')
    })

    it('falls back to rest', () => {
      const apis = ChainApis(health({ rest: [healthyUrl('https://rest')] }))
      expect(apis.bestServiceAddress()).toBe('https://rest/')
    })
  })

  describe('bestHeight', () => {
    it('returns the highest available block height', () => {
      const apis = ChainApis(health({
        rpc: [healthyUrl('https://a', { blockHeight: 5 }), healthyUrl('https://b', { blockHeight: 7, available: false })],
        rest: [healthyUrl('https://c', { blockHeight: 6 })]
      }))
      expect(apis.bestHeight()).toBe(6)
      expect(apis.bestHeight('rpc')).toBe(5)
    })

    it('returns -Infinity with no urls', () => {
      expect(ChainApis({}).bestHeight()).toBe(-Infinity)
    })
  })

  describe('bestUrls', () => {
    it('sorts by response time', () => {
      const apis = ChainApis(health({ rest: [
        healthyUrl('https://b', { responseTime: 300 }),
        healthyUrl('https://a', { responseTime: 100 })
      ] }))
      expect(apis.bestUrls('rest').map(u => u.address)).toEqual(['https://a/', 'https://b/'])
    })

    it('returns the url object with provider', () => {
      const apis = ChainApis(health({ rest: [healthyUrl('https://a', { provider: 'Prov' })] }))
      expect(apis.bestUrls('rest')).toEqual([{ address: 'https://a/', provider: 'Prov' }])
    })
  })

  describe('getUrls', () => {
    it('returns all urls across types', () => {
      const apis = ChainApis(health({
        rpc: [healthyUrl('https://a')],
        rest: [healthyUrl('https://b', { available: false })]
      }))
      expect(apis.getUrls()).toHaveLength(2)
      expect(apis.availableUrls('rest')).toHaveLength(0)
    })
  })
})
