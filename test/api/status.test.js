import { describe, it, expect } from 'vitest'
import { request } from '../helpers/app.js'

describe('liveness and middleware', () => {
  it('GET /status on a bare host returns ok', async () => {
    const res = await request().get('/status')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok' })
  })

  it('GET /status also works on an unknown subdomain', async () => {
    const res = await request('www').get('/status')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok' })
  })

  it('returns 404 for unknown paths on the bare host', async () => {
    const res = await request().get('/nope')
    expect(res.status).toBe(404)
  })

  it('sets CORS headers', async () => {
    const res = await request().get('/status').set('Origin', 'https://example.com')
    expect(res.status).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBe('https://example.com')
  })

  it('answers CORS preflight requests', async () => {
    const res = await request('chains').options('/')
      .set('Origin', 'https://example.com')
      .set('Access-Control-Request-Method', 'GET')
    expect(res.status).toBe(204)
    expect(res.headers['access-control-allow-methods']).toContain('GET')
  })
})
