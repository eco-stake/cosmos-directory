import { toBase64, toHex, fromHex } from '@cosmjs/encoding'
import { sha256 } from '@cosmjs/crypto'

// Deterministic 32 byte ed25519 pubkeys
export function pubKey(seed) {
  const bytes = new Uint8Array(32).fill(seed)
  return { '@type': '/cosmos.crypto.ed25519.PubKey', key: toBase64(bytes) }
}

export function hexAddressFor(pubkey) {
  const raw = sha256(Buffer.from(pubkey.key, 'base64'))
  return toHex(raw).slice(0, 40).toUpperCase()
}

export function base64AddressFor(pubkey) {
  return toBase64(fromHex(hexAddressFor(pubkey)))
}

export function chainJson(name, overrides = {}) {
  return {
    $schema: '../chain.schema.json',
    chain_name: name,
    status: 'live',
    network_type: 'mainnet',
    pretty_name: name[0].toUpperCase() + name.slice(1),
    chain_id: `${name}-1`,
    bech32_prefix: name.slice(0, 4),
    slip44: 118,
    website: `https://${name}.example`,
    codebase: {
      recommended_version: 'v1.0.0',
      cosmos_sdk_version: '0.47.0',
      tendermint_version: '0.37.0',
      cosmwasm_version: '0.30',
      cosmwasm_enabled: true
    },
    apis: {
      rpc: [{ address: `https://rpc.${name}.example`, provider: 'ecostake' }],
      rest: [{ address: `https://rest.${name}.example`, provider: 'Other Provider' }]
    },
    explorers: [{ kind: 'mintscan', url: `https://www.mintscan.io/${name}` }],
    keywords: ['test'],
    ...overrides
  }
}

export function assetlistJson(name, overrides = {}) {
  const symbol = name.slice(0, 4).toUpperCase()
  return {
    $schema: '../assetlist.schema.json',
    chain_name: name,
    assets: [{
      description: `${name} token`,
      denom_units: [{ denom: `u${name}`, exponent: 0 }, { denom: name, exponent: 6 }],
      base: `u${name}`,
      name: symbol,
      display: name,
      symbol,
      coingecko_id: name,
      logo_URIs: { png: `https://img.example/${name}.png` }
    }],
    ...overrides
  }
}

export const COMMIT = {
  oid: 'abc123',
  commit: {
    message: 'test',
    author: { name: 'test', email: 'test@example.com', timestamp: 1700000000, timezoneOffset: 0 }
  }
}

export function onChainValidator(address, seed, overrides = {}) {
  return {
    operator_address: address,
    consensus_pubkey: pubKey(seed),
    jailed: false,
    status: 'BOND_STATUS_BONDED',
    tokens: '1000000000',
    delegator_shares: '1000000000.000000000000000000',
    description: { moniker: `Validator ${seed}`, identity: `ID${seed}`, website: '', security_contact: '', details: '' },
    commission: {
      commission_rates: { rate: '0.050000000000000000', max_rate: '0.2', max_change_rate: '0.01' },
      update_time: '2022-01-01T00:00:00Z'
    },
    min_self_delegation: '1',
    rank: seed,
    ...overrides
  }
}

export function block(height, signatures, time = new Date().toISOString()) {
  return { height, time, signatures }
}
