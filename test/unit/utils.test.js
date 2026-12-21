import { describe, it, expect, vi } from 'vitest'
import { formatNumber, renderJson, executeSync, getAllPages, mapAsync } from '../../utils.js'
import { createUniqueQueue } from '../../uniqueQueue.js'
import { bignumber } from 'mathjs'

describe('utils', () => {
  it('formatNumber uses fixed notation', () => {
    expect(formatNumber(bignumber('1e21'))).toBe('1000000000000000000000')
    expect(formatNumber(undefined)).toBeUndefined()
  })

  it('renderJson renders the object or a 404', () => {
    const ctx = {}
    renderJson(ctx, { a: 1 })
    expect(ctx.body).toEqual({ a: 1 })
    const missing = {}
    renderJson(missing, undefined)
    expect(missing).toEqual({ status: 404, body: 'Not found' })
  })

  it('mapAsync maps in parallel', async () => {
    expect(await mapAsync([1, 2], async n => n * 2)).toEqual([2, 4])
  })

  it('executeSync runs calls in batches', async () => {
    const order = []
    let running = 0, maxRunning = 0
    const calls = [1, 2, 3, 4, 5].map(n => async () => {
      running++; maxRunning = Math.max(maxRunning, running)
      await new Promise(r => setTimeout(r, 5))
      order.push(n); running--
    })
    await executeSync(calls, 2)
    expect(order).toHaveLength(5)
    expect(maxRunning).toBe(2)
  })

  it('getAllPages follows pagination.next_key', async () => {
    const getPage = vi.fn(async (key) => ({
      body: JSON.stringify({ items: [key || 'first'], pagination: { next_key: key ? null : 'second' } })
    }))
    const pages = await getAllPages(getPage)
    expect(pages.map(p => p.items[0])).toEqual(['first', 'second'])
    expect(getPage).toHaveBeenCalledTimes(2)
  })

  it('getAllPages stops on an empty result', async () => {
    expect(await getAllPages(async () => undefined)).toEqual([])
  })
})

describe('createUniqueQueue', () => {
  function deferred() {
    let resolve
    const promise = new Promise(r => { resolve = r })
    return { promise, resolve }
  }

  it('skips a task while one with the same key is waiting', async () => {
    const queue = createUniqueQueue({ concurrency: 1 })
    const blocker = deferred()
    const ran = []
    queue.add('block', () => blocker.promise)
    const first = queue.add('chain', async () => ran.push('first'))
    const duplicate = queue.add('chain', async () => ran.push('duplicate'))
    queue.add('other', async () => ran.push('other'))

    expect(first).toBeInstanceOf(Promise)
    expect(duplicate).toBeUndefined()
    expect(queue.size).toBe(2)

    blocker.resolve()
    await queue.onIdle()
    expect(ran).toEqual(['first', 'other'])
  })

  it('accepts the key again once its task has started', async () => {
    const queue = createUniqueQueue({ concurrency: 1 })
    const running = deferred()
    const started = deferred()
    queue.add('chain', () => { started.resolve(); return running.promise })
    await started.promise
    expect(queue.add('chain', async () => 'again')).toBeInstanceOf(Promise)
    running.resolve()
    await queue.onIdle()
  })

  it('accepts the key again after its task fails', async () => {
    const queue = createUniqueQueue({ concurrency: 1 })
    await expect(queue.add('chain', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(queue.add('chain', async () => 'ok')).toBeInstanceOf(Promise)
    await queue.onIdle()
  })

  it('does not leave skipped tasks pending in the queue', async () => {
    const queue = createUniqueQueue({ concurrency: 1 })
    const blocker = deferred()
    queue.add('block', () => blocker.promise)
    for (let i = 0; i < 100; i++) queue.add('chain', async () => {})
    expect(queue.size).toBe(1)
    blocker.resolve()
    await queue.onIdle()
    expect(queue.size).toBe(0)
    expect(queue.pending).toBe(0)
  })
})
