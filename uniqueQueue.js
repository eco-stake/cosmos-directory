import PQueue from 'p-queue'

// A p-queue that skips tasks whose key is already waiting to run.
// Once a task starts, its key can be queued again.
export function createUniqueQueue(opts) {
  const queue = new PQueue(opts)
  const waiting = new Set()

  function add(key, fn) {
    if (waiting.has(key)) return

    waiting.add(key)
    return queue.add(() => {
      waiting.delete(key)
      return fn()
    })
  }

  return {
    add,
    onIdle: () => queue.onIdle(),
    get size() { return queue.size },
    get pending() { return queue.pending }
  }
}
