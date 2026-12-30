/** The `powerInhibitUi` Remote: the current sleep hold state first, then each change, until the follower or the service leaves. */
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import PowerInhibitUi from '../src/index.ts'
import type { PowerInhibitState } from '../src/types.ts'

/** Sleep hold service whose state the test sets, and which reports when the Remote reads it. */
class FakeHold extends Service {
  private current: PowerInhibitState = 'idle'
  private reading = Promise.withResolvers<undefined>()

  constructor(ctx: Context) {
    super(ctx, 'powerInhibit')
  }

  /** @returns the state the test set last. */
  get state(): PowerInhibitState {
    this.reading.resolve(undefined)
    return this.current
  }

  /** @param state - the state later reads return. */
  set(state: PowerInhibitState): void {
    this.current = state
  }

  /** @returns a promise settled by the next read of the state. */
  nextRead(): Promise<undefined> {
    this.reading = Promise.withResolvers<undefined>()
    return this.reading.promise
  }
}

async function bench() {
  const ctx = new Context()
  const hold = new FakeHold(ctx)
  let service: PowerInhibitUi | undefined
  const fiber = ctx.plugin(PowerInhibitUi)
  await fiber
  await ctx.plugin({
    inject: ['powerInhibitUi'],
    apply: (plugin: Context) => { service = plugin.powerInhibitUi },
  })
  if (service === undefined) throw new Error('the Remote did not start')
  const remote = service
  const change = (state: PowerInhibitState): void => {
    hold.set(state)
    ctx.emit('power-inhibit/state', state)
  }
  const follow = (signal: AbortSignal) => remote.follow(signal)[Symbol.asyncIterator]()
  return { ctx, hold, fiber, change, follow }
}

describe('PowerInhibitUi.follow', () => {
  it('sends the current state, then each change, and skips a notice that changed nothing', async () => {
    const b = await bench()
    const abort = new AbortController()
    const states = b.follow(abort.signal)
    expect(await states.next()).toEqual({ done: false, value: 'idle' })
    b.change('active')
    expect(await states.next()).toEqual({ done: false, value: 'active' })
    b.ctx.emit('power-inhibit/state', 'active')
    const read = b.hold.nextRead()
    const pending = states.next()
    await read
    b.change('failed')
    expect(await pending).toEqual({ done: false, value: 'failed' })
    abort.abort()
    await b.fiber.dispose()
  })

  it('ends when its follower leaves, and sends nothing to a follower that already left', async () => {
    const b = await bench()
    const abort = new AbortController()
    const states = b.follow(abort.signal)
    expect(await states.next()).toEqual({ done: false, value: 'idle' })
    const pending = states.next()
    abort.abort()
    expect(await pending).toEqual({ done: true, value: undefined })
    b.change('active')
    expect(await b.follow(abort.signal).next()).toEqual({ done: true, value: undefined })
    await b.fiber.dispose()
  })

  it('ends every follower when the service stops', async () => {
    const b = await bench()
    const first = b.follow(new AbortController().signal)
    const second = b.follow(new AbortController().signal)
    expect(await first.next()).toEqual({ done: false, value: 'idle' })
    expect(await second.next()).toEqual({ done: false, value: 'idle' })
    const ending = [first.next(), second.next()]
    await b.fiber.dispose()
    expect(await Promise.all(ending)).toEqual([{ done: true, value: undefined }, { done: true, value: undefined }])
  })
})
