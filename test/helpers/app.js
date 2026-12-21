import supertest from 'supertest'
import { createApp } from '../../server.js'
import ChainRegistry from '../../chains/chainRegistry.js'
import { currentClient } from './redis.js'

export const DOMAIN = 'cosmos.directory'

export function buildApp({ config = {} } = {}) {
  const client = currentClient()
  return createApp(client, {
    chainRegistry: ChainRegistry(client, { config })
  })
}

// request('chains').get('/') sends Host: chains.cosmos.directory
export function request(subdomain, opts = {}) {
  const app = opts.app || buildApp(opts)
  const host = subdomain ? `${subdomain}.${DOMAIN}` : DOMAIN
  const agent = supertest(app.callback())
  const wrap = (method) => (path) => agent[method](path).set('Host', host)
  return {
    get: wrap('get'),
    post: wrap('post'),
    options: wrap('options'),
    head: wrap('head')
  }
}
