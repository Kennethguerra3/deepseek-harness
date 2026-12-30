import { describe, expect, it } from 'vitest'
import { TextQueue } from '../src/text-queue.ts'

/** The order, joining, and end of the text one reader receives. */

describe('a text queue', () => {
  it('joins the pieces queued before the reader asks, and drops empty ones', async () => {
    const queue = new TextQueue()
    queue.push('a')
    queue.push('')
    queue.push('b')
    queue.close()
    const read: string[] = []
    for await (const piece of queue) read.push(piece)
    expect(read).toEqual(['ab'])
  })

  it('wakes a waiting reader for each piece and for the end', async () => {
    const queue = new TextQueue()
    const reader = queue[Symbol.asyncIterator]()
    const first = reader.next()
    queue.push('one')
    await expect(first).resolves.toEqual({ value: 'one', done: false })
    const end = reader.next()
    queue.close()
    await expect(end).resolves.toEqual({ value: undefined, done: true })
  })

  it('drops text pushed after it closed', async () => {
    const queue = new TextQueue()
    queue.close()
    queue.push('late')
    const read: string[] = []
    for await (const piece of queue) read.push(piece)
    expect(read).toEqual([])
  })
})
