import Koa from "koa";
import cors from "@koa/cors";
import ChainRegistry from './chains/chainRegistry.js';
import ChainsController from './chains/chainsController.js'
import ValidatorRegistry from './validators/validatorRegistry.js';
import ValidatorsController from './validators/validatorsController.js'
import ProxyController from './proxy/proxyController.js'
import StatusController from './status/statusController.js'
import Router from '@koa/router';
import { subdomains } from './lib/subdomains.js'
import Bugsnag from "@bugsnag/js"
import BugsnagPluginKoa from "@bugsnag/plugin-koa"

export function createApp(client, opts = {}) {
  const app = new Koa();

  if(process.env.BUGSNAG_KEY){
    Bugsnag.start({
      apiKey: process.env.BUGSNAG_KEY,
      plugins: [BugsnagPluginKoa],
      enabledReleaseStages: ['production', 'staging'],
      releaseStage: process.env.NODE_ENV
    })
    const middleware = Bugsnag.getPlugin('koa')

    // This must be the first piece of middleware in the stack.
    // It can only capture errors in downstream middleware
    app.use(middleware.requestHandler)
    app.on('error', middleware.errorHandler)
  }

  app.use(cors());

  const chainRegistry = opts.chainRegistry || ChainRegistry(client)
  const validatorRegistry = opts.validatorRegistry || ValidatorRegistry(client)

  const proxyController = ProxyController(client, chainRegistry)
  app.use(subdomains({
    rest: proxyController.routes('rest'),
    rpc: proxyController.routes('rpc'),
    chains: ChainsController(chainRegistry).routes(),
    validators: ValidatorsController(chainRegistry, validatorRegistry).routes(),
    status: StatusController(client, chainRegistry).routes()
  }));

  const router = new Router()
  router.get('/status', async (ctx, next) => {
    ctx.body = {
      status: 'ok'
    }
  });
  app.use(router.routes());

  return app
}

export default createApp
