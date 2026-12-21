import { describe, it, expect, vi } from 'vitest'

// Bugsnag is only enabled when BUGSNAG_KEY is set. Releases are only sent for
// production/staging, so nothing is reported from tests.
vi.hoisted(() => { process.env.BUGSNAG_KEY = '0123456789abcdef0123456789abcdef' })

const { request } = await import('../helpers/app.js')
const { getClient } = await import('../helpers/redis.js')

describe('with Bugsnag enabled', () => {
  it('serves requests', async () => {
    const res = await request().get('/status')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok' })
  })

  it('handles errors through the Bugsnag error handler', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const client = await getClient()
    // A malformed chain list makes the chains API throw
    await client.json.set('chain-registry:paths', '$', 'not-a-list')
    const res = await request('chains').get('/')
    expect(res.status).toBe(500)
    expect((await request().get('/status')).status).toBe(200)
    consoleError.mockRestore()
  })
})
