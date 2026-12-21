import http from 'node:http'
import zlib from 'node:zlib'
import { afterEach } from 'vitest'

const servers = new Set()

// Close every fake node after each test
afterEach(async () => {
  await Promise.all([...servers].map(s => s.close()))
})

export function header({ chainId = 'testchain-1', height = 1000, time = new Date().toISOString() } = {}) {
  return { chain_id: chainId, height: String(height), time }
}

export function restBlock(opts = {}) {
  return { block: { header: header(opts), last_commit: { signatures: opts.signatures || [] } } }
}

export function rpcBlock(opts = {}) {
  return { jsonrpc: '2.0', id: -1, result: restBlock(opts) }
}

export function rpcStatus(txIndex = 'on') {
  return { jsonrpc: '2.0', id: -1, result: { node_info: { other: { tx_index: txIndex } } } }
}

export function restNodeInfo(txIndex = 'on', { version = '0.37.0', appVersion = '1.0.0', sdkVersion = '0.47.0' } = {}) {
  return {
    default_node_info: { version, other: { tx_index: txIndex } },
    application_version: { version: appVersion, cosmos_sdk_version: sdkVersion }
  }
}

// Default routes for a healthy node of each type
export function rpcRoutes(opts = {}) {
  return {
    '/block': { body: rpcBlock(opts) },
    '/status': { body: rpcStatus(opts.txIndex) }
  }
}

export function restRoutes(opts = {}) {
  return {
    '/cosmos/base/tendermint/v1beta1/blocks/latest': { body: restBlock(opts) },
    '/cosmos/base/tendermint/v1beta1/node_info': { body: restNodeInfo(opts.txIndex) }
  }
}

/**
 * A fake Cosmos node.
 * routes: { '/path': { status, body, headers, delay, redirect, chunked, gzip } | (req, res, body) => void }
 * Paths are matched without the query string. Unmatched paths 404.
 */
export async function fakeNode(routes = {}) {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', async () => {
      // Match the raw path so double slashes etc. are visible to tests
      const [path, ...rest] = req.url.split('?')
      const query = rest.length ? `?${rest.join('?')}` : ''
      requests.push({ method: req.method, url: req.url, path, query, headers: req.headers, body })
      const route = node.routes[path]
      if (typeof route === 'function') return route(req, res, body)
      if (!route) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ code: 5, message: 'Not Implemented' }))
      }
      if (route.delay) await new Promise(r => setTimeout(r, route.delay))
      if (route.redirect) {
        res.writeHead(route.status || 302, { Location: route.redirect })
        return res.end()
      }
      let payload = typeof route.body === 'string' ? route.body : JSON.stringify(route.body ?? {})
      const headers = { 'Content-Type': 'application/json', ...route.headers }
      // Compress regardless of Accept-Encoding, as some nodes do
      if (route.gzip) {
        payload = zlib.gzipSync(payload)
        headers['Content-Encoding'] = 'gzip'
      }
      if (!route.chunked) headers['Content-Length'] = Buffer.byteLength(payload)
      res.writeHead(route.status || 200, headers)
      res.end(payload)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  const node = {
    routes: { ...routes },
    requests,
    port,
    url: `http://127.0.0.1:${port}`,
    requestsTo(path) {
      return requests.filter(r => r.path === path)
    },
    async close() {
      servers.delete(node)
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    }
  }
  servers.add(node)
  return node
}

// An address nothing is listening on
export async function closedAddress() {
  const server = http.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return `http://127.0.0.1:${port}`
}
