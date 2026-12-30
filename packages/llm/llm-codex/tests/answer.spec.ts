import { describe, expect, it } from 'vitest'
import { AnswerStream } from '../src/answer.ts'

/**
 * The answer stream on its own: the route's tests reach it through a process whose timing decides whether pieces are
 * joined, so the orderings it must handle are pinned here.
 */

async function read(stream: AnswerStream): Promise<string[]> {
  const pieces: string[] = []
  for await (const piece of stream) pieces.push(piece)
  return pieces
}

describe('AnswerStream', () => {
  it('joins the pieces written before the reader takes them, then ends when closed', async () => {
    const stream = new AnswerStream(100)
    stream.write('Hel')
    stream.write('lo')
    stream.close()
    stream.write(' ignored')
    await expect(read(stream)).resolves.toEqual(['Hello'])
    expect(stream.exceeded()).toBe(false)
  })

  it('hands a piece to a waiting reader as soon as it is written', async () => {
    const stream = new AnswerStream(100)
    const reader = stream[Symbol.asyncIterator]()
    const first = reader.next()
    stream.write('one')
    await expect(first).resolves.toEqual({ value: 'one', done: false })
    const second = reader.next()
    stream.write('two')
    await expect(second).resolves.toEqual({ value: 'two', done: false })
    const end = reader.next()
    stream.close()
    await expect(end).resolves.toEqual({ value: undefined, done: true })
  })

  it('keeps the text before the limit, ends the reader at the piece that passes it, and keeps nothing after', async () => {
    const stream = new AnswerStream(5)
    const reader = stream[Symbol.asyncIterator]()
    const first = reader.next()
    stream.write('12345')
    await expect(first).resolves.toEqual({ value: '12345', done: false })
    const end = reader.next()
    stream.write('6')
    stream.write('7')
    await expect(end).resolves.toEqual({ value: undefined, done: true })
    expect(stream.exceeded()).toBe(true)
  })
})
