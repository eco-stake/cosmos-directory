// Route requests to middleware by subdomain, e.g. chains.cosmos.directory.
// The host's subdomains must match a registered name exactly.
export function subdomains(handlers) {
  return (ctx, next) => {
    const subs = ctx.subdomains
    const handler = subs.length === 1 && Object.hasOwn(handlers, subs[0]) && handlers[subs[0]]
    return handler ? handler(ctx, next) : next()
  }
}
