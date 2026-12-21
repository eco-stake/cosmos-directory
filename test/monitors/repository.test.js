import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import git from 'isomorphic-git'
import Repository from '../../repository/repository.js'
import { getClient } from '../helpers/redis.js'
import { chainJson, assetlistJson } from '../fixtures/index.js'

function write(dir, file, data) {
  fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true })
  fs.writeFileSync(path.join(dir, file), typeof data === 'string' ? data : JSON.stringify(data))
}

// Build a local repo with an origin/<branch> ref, as a clone would have
async function buildRepo(files, branch = 'master') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmos-directory-repo-'))
  for (const [file, data] of Object.entries(files)) write(dir, file, data)
  await git.init({ fs, dir, defaultBranch: branch })
  await git.add({ fs, dir, filepath: '.' })
  const oid = await git.commit({ fs, dir, message: 'test commit', author: { name: 'Test', email: 'test@example.com', timestamp: 1700000000, timezoneOffset: 0 } })
  await git.writeRef({ fs, dir, ref: `refs/remotes/origin/${branch}`, value: oid })
  return { dir, oid }
}

describe('Repository.loadData', () => {
  let client, repo

  beforeEach(async () => {
    client = await getClient()
  })

  afterEach(() => {
    if (repo) fs.rmSync(repo.dir, { recursive: true, force: true })
  })

  it('loads a chain registry into redis', async () => {
    repo = await buildRepo({
      'testchain/chain.json': chainJson('testchain'),
      'testchain/assetlist.json': assetlistJson('testchain'),
      'testchain/images/logo.png': 'png',
      'killedchain/chain.json': chainJson('killedchain', { status: 'killed' }),
      '_template/chain.json': chainJson('template'),
      '.github/workflows/ci.json': {},
      'nochain/README.md': 'no chain.json',
      'README.md': 'root file'
    })
    await client.json.set('chain-registry:killedchain', '$', { stale: true })

    const repository = Repository(client, 'https://github.com/cosmos/chain-registry', 'master', {
      dir: repo.dir,
      exclude: ['_template'],
      require: 'chain.json',
      filter: (chain) => chain.chain.status !== 'killed'
    })
    await repository.loadData()

    expect(await client.json.get('chain-registry:paths')).toEqual(['testchain'])
    expect(await client.json.get('chain-registry:testchain')).toEqual({
      path: 'testchain',
      chain: chainJson('testchain'),
      assetlist: assetlistJson('testchain')
    })
    // filtered chains are removed
    expect(await client.exists('chain-registry:killedchain')).toBe(0)
    expect(await client.exists('chain-registry:_template')).toBe(0)
    expect(await client.exists('chain-registry:nochain')).toBe(0)
    expect(await client.json.get('chain-registry:repository')).toEqual({
      name: 'chain-registry', url: 'https://github.com/cosmos/chain-registry', branch: 'master'
    })
    const commit = await client.json.get('chain-registry:commit')
    expect(commit.oid).toBe(repo.oid)
    expect(commit.commit.author.timestamp).toBe(1700000000)
  })

  it('loads a validator registry and stores address metadata', async () => {
    repo = await buildRepo({
      'ecostake/profile.json': { name: 'ECO Stake', identity: 'ID' },
      'ecostake/chains.json': { chains: [{ name: 'testchain', address: 'testvaloper1a' }, { name: 'other', address: 'othervaloper1a' }] },
      'noprofile/profile.json': { name: 'No chains' }
    }, 'main')
    const repository = Repository(client, 'https://github.com/eco-stake/validator-registry', 'main', {
      dir: repo.dir,
      require: 'chains.json',
      storeMeta: async (name, allData) => {
        await client.json.set(`${name}:addresses`, '$', allData.reduce((sum, validator) => {
          for (const chain of validator.chains.chains) sum[chain.address] = validator.path
          return sum
        }, {}))
      }
    })
    await repository.loadData()

    expect(await client.json.get('validator-registry:paths')).toEqual(['ecostake'])
    expect(await client.json.get('validator-registry:ecostake')).toMatchObject({ path: 'ecostake', profile: { name: 'ECO Stake' } })
    expect(await client.json.get('validator-registry:addresses')).toEqual({ testvaloper1a: 'ecostake', othervaloper1a: 'ecostake' })
    expect((await client.json.get('validator-registry:repository')).branch).toBe('main')
  })

  it('reads from a sub path of the repository', async () => {
    repo = await buildRepo({ 'testnets/testchain/chain.json': chainJson('testchain', { network_type: 'testnet' }) })
    const repository = Repository(client, 'https://github.com/cosmos/chain-registry', 'master', {
      dir: repo.dir, path: 'testnets', require: 'chain.json'
    })
    await repository.loadData()
    expect(await client.json.get('chain-registry:paths')).toEqual(['testchain'])
  })
})
