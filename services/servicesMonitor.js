import PQueue from 'p-queue';
import got from 'got';
import _ from 'lodash'
import { createAgent, debugLog, executeSync, timeStamp, getAllPages } from '../utils.js';

const VALIDATOR_THROTTLE = process.env.VALIDATOR_THROTTLE ?? 5000
const COINGECKO_THROTTLE = process.env.COINGECKO_THROTTLE ?? 5000

// Overridable for testing
const coingeckoUrl = () => process.env.COINGECKO_URL || 'https://api.coingecko.com'
const stakingRewardsUrl = () => process.env.STAKING_REWARDS_URL || 'https://api.stakingrewards.com'

function ServicesMonitor() {
  const agent = createAgent();
  const chainQueue = new PQueue({ concurrency: 20 });
  const stakingRewardsQueue = new PQueue({ concurrency: 1 });
  const coingeckoQueue = new PQueue({ concurrency: 1 });
  const gotOpts = {
    timeout: { request: 60000 },
    retry: { limit: 2 },
    headers: { 'User-Agent': 'cosmos-directory' },
    agent: agent
  }

  async function refreshServices(client, chains, stakingRewardsKey) {
    timeStamp('Running services update');
    const promises = [
      refreshCoingecko(client, chains),
      refreshDelegations(client, chains)
    ]
    if (stakingRewardsKey) {
      promises.push(refreshStakingRewards(client, chains, stakingRewardsKey))
    }
    await Promise.all(promises)
  }

  async function refreshDelegations(client, chains) {
    try {
      await Promise.all([...chains].map((chain) => {
        const request = async () => {
          try {
            const validators = await client.json.get('validators:' + chain.path) || {}
            if(!validators?.validators) return

            const calls = Object.entries(validators.validators).map(([address, validator]) => {
              return async () => {
                try {
                  const apis = await chain.apis()
                  const height = apis.bestHeight('rest')
                  const url = apis.bestAddress('rest')
                  if(url){
                    const delegations = await getDelegationInfo(url, validator, chain)
                    await client.json.set('validators:' + chain.path, `$.validators["${address}"].delegations`, delegations)
                    const slashes = chain.config.monitor.slashes ? (await getSlashes(url, height, validator.operator_address)) : null
                    await client.json.set('validators:' + chain.path, `$.validators["${address}"].slashes`, slashes)

                    // throttle as these requests are heavy
                    await new Promise(r => setTimeout(r, VALIDATOR_THROTTLE));
                  }else{
                    timeStamp(chain.path, address, 'Validator delegations no API URL')
                  }
                } catch (error) { debugLog(chain.path, address, 'Validator delegations update failed', error.message) }
              }
            })
            await executeSync(calls, 1)
            debugLog(chain.path, 'Validator delegations update complete')
          } catch (e) { timeStamp(chain.path, 'Validator delegations update failed', e.message) }
        };
        return chainQueue.add(request, { identifier: chain.path });
      }));
      debugLog('Validator delegations update complete')
    } catch (e) { timeStamp('Validator delegations update failed', e.message) }
  }

  const getDelegationInfo = async (url, validator, chain) => {
    try {
      let count
      if(chain.config.monitor.delegations){
        const searchParams = new URLSearchParams();
        searchParams.append("pagination.limit", 1);
        searchParams.append("pagination.count_total", true);
        const response = await got.get(`${url}cosmos/staking/v1beta1/validators/${validator.operator_address}/delegations?${searchParams.toString()}`, gotOpts);
        const data = JSON.parse(response.body)
        count = data.pagination?.total
        count = count ? parseInt(count) : validator.delegations?.total_count
      }
      return {
        total_tokens: validator.tokens,
        total_count: count
      }
    } catch (error) {
      if (error.response?.statusCode === 404) {
        return {
          total_tokens: validator.tokens,
          total_count: validator.delegations?.total_count
        }
      }
      throw error
    }
  }

  const getSlashes = async (url, height, operatorAddress) => {
    const pages = await getAllPages((nextKey) => {
      const searchParams = new URLSearchParams();
      searchParams.append("pagination.limit", 100);
      searchParams.append("ending_height", height);
      if (nextKey) searchParams.append("pagination.key", nextKey);
      return got.get(`${url}cosmos/distribution/v1beta1/validators/${operatorAddress}/slashes?` + searchParams.toString(), gotOpts).catch(error => {
        throw error
      });
    })
    return pages.map((el) => el.slashes).flat()
  }

  async function refreshCoingecko(client, chains) {
    try {
      await Promise.all([...chains].map((chain) => {
        const request = async () => {
          try {
            const assets = chain.assets?.filter(el => el.coingecko_id)
            if(!assets || !assets.length) return

            const coingeckoIds = assets.map(el => el.coingecko_id).join(',')
            const prices = await got.get(`${coingeckoUrl()}/api/v3/simple/price?ids=${coingeckoIds}&vs_currencies=usd`, gotOpts).json()
            const data = assets.reduce((sum, asset) => {
              const price = prices[asset.coingecko_id]
              if(price?.usd && asset.display?.denom) sum[asset.display.denom] = price
              return sum
            }, {})
            await client.json.del('chains:' + chain.path, { path: '$.services.coingecko' }); // clean up
            await client.json.set('chains:' + chain.path, '$', {}, { NX: true });
            await client.json.set('chains:' + chain.path, '$.prices', {}, { NX: true });
            await client.json.set('chains:' + chain.path, '$.prices.coingecko', { ...data });

            // throttle as Coingecko limits requests
            await new Promise(r => setTimeout(r, COINGECKO_THROTTLE));
            debugLog(chain.path, 'Coingecko update complete')
          } catch (e) { timeStamp(chain.path, 'Coingecko check failed', e.message) }
        };
        return coingeckoQueue.add(request, { identifier: chain.path });
      }));
      debugLog('Coingecko update complete')
    } catch (e) { timeStamp('Coingecko check failed', e.message) }
  }

  async function refreshStakingRewards(client, chains, stakingRewardsKey) {
    try {
      const opts = {
        ...gotOpts,
        headers: {
          'X-API-KEY': `${stakingRewardsKey}`
        }
      }
      const assetResponse = await got.post(`${stakingRewardsUrl()}/public/query`, { ...opts, json:
        {
          query: `
            {
              assets (where: { tags: { tagKeys: ["cosmos-ecosystem"]} }, limit: 500) {
                  name
                  slug
                  symbol
                }
            }
          `
        }
      }).json()
      const assets = assetResponse.data.assets

      await Promise.all([...chains].map((chain) => {
        const request = async () => {
          try {
            let asset
            if(!['nomic'].includes(chain.path)){
              asset = assets.find(el => chain.symbol && el.symbol === chain.symbol.toUpperCase())
            }
            const validators = await client.json.get('validators:' + chain.path)
            if (asset) {
              await client.json.set('chains:' + chain.path, '$', {}, { NX: true });
              await client.json.set('chains:' + chain.path, '$.services', {}, { NX: true });
              await client.json.set('chains:' + chain.path, '$.services.staking_rewards', asset);
              if(!validators?.validators) return

              const providerResponse = await got.post(`${stakingRewardsUrl()}/public/query`, { ...opts, json:
                {
                  query: `
                    {
                      rewardOptions(where: {inputAsset: {slugs: ["${asset.slug}"]}, typeKeys: ["pos"]}, limit: 500, order: {metricKey_desc: "staked_tokens"}) {
                        providers(limit: 1) {
                          name
                          isVerified
                          slug
                        }
                        validators(limit: 100) {
                          address
                        }
                      }
                    }
                  `
                }
              }).json()
              const providers = providerResponse.data.rewardOptions
              const calls = Object.entries(validators.validators).map(([address, validator]) => {
                return async () => {
                  const assetProvider = providers.find(provider => {
                    return provider.validators?.find(el => el.address === address)
                  })
                  if (assetProvider?.providers) {
                    const provider = assetProvider.providers[0]
                    await client.json.set('validators:' + chain.path, `$.validators["${address}"].services`, {}, { NX: true });
                    await client.json.set('validators:' + chain.path, `$.validators["${address}"].services.staking_rewards`, {
                      name: provider.name,
                      verified: provider.isVerified,
                      slug: provider.slug
                    });
                  }
                }
              })
              await executeSync(calls, 20)
              debugLog(chain.path, 'Staking Rewards update complete')
            } else {
              debugLog(chain.path, 'Staking Rewards asset not found')
              await client.json.del('chains:' + chain.path, { path: '$.services.staking_rewards' });
              if(!validators?.validators) return

              const calls = Object.entries(validators.validators).map(([address, validator]) => {
                return async () => {
                  await client.json.del('validators:' + chain.path, { path: `$.validators["${address}"].services.staking_rewards` });
                }
              })
              await executeSync(calls, 20)
            }
          } catch (e) { timeStamp(chain.path, 'Staking Rewards check failed', e.message) }
        };
        return stakingRewardsQueue.add(request, { identifier: chain.path });
      }));
      debugLog('Staking Rewards update complete')
    } catch (e) { timeStamp('Staking Rewards check failed', e.message) }
  }

  return {
    refreshServices
  }
}

export default ServicesMonitor
