import { describe, it, expect, vi } from 'vitest'
import { formatNumber, renderJson, executeSync, getAllPages, mapAsync } from '../../utils.js'
import { UniqueQueue } from '../../uniqueQueue.js'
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

describe('UniqueQueue', () => {
  it('ignores jobs with a duplicate identifier', () => {
    const queue = new UniqueQueue()
    const a = () => 'a'
    queue.enqueue(a, { identifier: 'x' })
    queue.enqueue(() => 'b', { identifier: 'x' })
    queue.enqueue(() => 'c', { identifier: 'y' })
    expect(queue.size).toBe(2)
    expect(queue.dequeue()).toBe(a)
    expect(queue.size).toBe(1)
  })
})
