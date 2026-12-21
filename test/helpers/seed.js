import { COMMIT, chainJson, assetlistJson } from '../fixtures/index.js'

// Mirrors repository/repository.js loadData output
export async function seedChainRegistry(client, chains, { commit = COMMIT, repository } = {}) {
  for (const [path, data] of Object.entries(chains)) {
    await client.json.set(`chain-registry:${path}`, '$', { path, ...data })
  }
  await client.json.set('chain-registry:paths', '$', Object.keys(chains))
  if (commit) await client.json.set('chain-registry:commit', '$', commit)
  await client.json.set('chain-registry:repository', '$', repository || {
    name: 'chain-registry', url: 'https://github.com/cosmos/chain-registry', branch: 'master'
  })
}

export async function seedChain(client, name, { chain = {}, assetlist } = {}) {
  return seedChainRegistry(client, {
    [name]: { chain: chainJson(name, chain), assetlist: assetlist === null ? undefined : (assetlist || assetlistJson(name)) }
  })
}

// Mirrors status/healthMonitor.js buildUrl output
export function healthyUrl(address, overrides = {}) {
  const { provider, ...rest } = overrides
  return {
    url: { address, provider: provider || 'test' },
    finalAddress: address.replace(/\/?$/, '/'),
    errorCount: 0,
    available: true,
    blockHeight: 1000,
    blockTime: Date.now(),
    responseTime: 100,
    lastSuccessAt: Date.now(),
    lastCheck: Date.now(),
    ...rest
  }
}

export async function seedHealth(client, path, health) {
  const data = {}
  for (const [type, urls] of Object.entries(health)) {
    data[type] = urls.reduce((sum, url) => {
      sum[url.url.address] = url
      return sum
    }, {})
  }
  await client.json.set(`health:${path}`, '$', data)
}

export async function seedChainParams(client, path, data) {
  await client.json.set(`chains:${path}`, '$', data)
}

// Mirrors chainWorker.js validator repository storeMeta
export async function seedValidatorRegistry(client, validators, { commit = COMMIT } = {}) {
  const addresses = {}
  for (const v of validators) {
    await client.json.set(`validator-registry:${v.path}`, '$', v)
    for (const chain of v.chains.chains) addresses[chain.address] = v.path
  }
  await client.json.set('validator-registry:paths', '$', validators.map(v => v.path))
  await client.json.set('validator-registry:addresses', '$', addresses)
  if (commit) await client.json.set('validator-registry:commit', '$', commit)
  await client.json.set('validator-registry:repository', '$', {
    name: 'validator-registry', url: 'https://github.com/eco-stake/validator-registry', branch: 'master'
  })
}

export function registryValidator(path, chains, profile = {}) {
  return {
    path,
    profile: { name: path, identity: `ID-${path}`, ...profile },
    chains: { $schema: '../chains.schema.json', name: path, chains }
  }
}

export async function seedChainValidators(client, path, validators) {
  await client.json.set(`validators:${path}`, '$', {
    chainId: `${path}-1`,
    lastUpdated: Date.now(),
    validators: validators.reduce((sum, v) => {
      sum[v.operator_address] = v
      return sum
    }, {})
  })
}

export async function seedBlocks(client, path, blocks) {
  const sorted = [...blocks].sort((a, b) => b.height - a.height)
  await client.json.set(`blocks:${path}`, '$', sorted[0])
  for (const b of sorted) {
    await client.json.set(`blocks:${path}#${b.height}`, '$', b)
  }
}
