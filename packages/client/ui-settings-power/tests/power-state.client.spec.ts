/** The row's sleep hold state: one Host stream while someone reads it, reopened after a connection reset. */
import { describe, expect, it, vi } from 'vitest'
import { PowerStateFeed } from '../src/client/power-state.ts'
import type { PowerInhibitState } from '../src/types.ts'
import { feed, type FedStream } from './fed-stream.client.ts'

function bench() {
  const streams: FedStream[] = []
  const open = vi.fn((signal: AbortSignal) => {
    const stream = feed(signal)
    streams.push(stream)
    return stream
  })
  const resets = new Set<() => void>()
  const stopResets = vi.fn()
  const onReset = vi.fn((listener: () => void) => {
    resets.add(listener)
    return () => {
      stopResets()
      resets.delete(listener)
    }
  })
  const hold = new PowerStateFeed(open, onReset)
  const reset = (): void => { for (const listener of [...resets]) listener() }
  const stream = (index: number): FedStream => {
    const found = streams[index]
    if (found === undefined) throw new Error(`stream ${index} was not opened`)
    return found
  }
  return { hold, open, onReset, stopResets, reset, stream }
}

/** A reader that records each state it was told about and lets the test wait for the next one. */
function reader(hold: PowerStateFeed) {
  const seen: (PowerInhibitState | null)[] = []
  let next = Promise.withResolvers<undefined>()
  const stop = hold.subscribe(() => {
    seen.push(hold.getSnapshot().state)
    next.resolve(undefined)
  })
  return {
    seen,
    stop,
    /** @returns a promise settled by the next notification after this call. */
    changed(): Promise<undefined> {
      next = Promise.withResolvers<undefined>()
      return next.promise
    },
  }
}

describe('PowerStateFeed', () => {
  it('opens one stream for the first reader, shows each state, and closes it with the last reader', async () => {
    const b = bench()
    expect(b.hold.getSnapshot()).toEqual({ state: null })
    const first = reader(b.hold)
    const second = reader(b.hold)
    expect(b.open).toHaveBeenCalledOnce()
    expect(b.onReset).toHaveBeenCalledOnce()
    const shown = first.changed()
    b.stream(0).push('active')
    await shown
    expect(b.hold.getSnapshot()).toEqual({ state: 'active' })
    expect(first.seen).toEqual(['active'])
    expect(second.seen).toEqual(['active'])
    first.stop()
    first.stop()
    expect(b.stream(0).disposed).not.toHaveBeenCalled()
    second.stop()
    expect(b.stream(0).disposed).toHaveBeenCalledOnce()
    expect(b.stream(0).signal.aborted).toBe(true)
    expect(b.stopResets).toHaveBeenCalledOnce()
    await b.stream(0).finished
    expect(b.hold.getSnapshot()).toEqual({ state: 'active' })
  })

  it('opens a new stream after a connection reset and ignores what the old one still delivers', async () => {
    const b = bench()
    const r = reader(b.hold)
    let shown = r.changed()
    b.stream(0).push('active')
    await shown
    b.reset()
    expect(b.open).toHaveBeenCalledTimes(2)
    expect(b.stream(0).disposed).toHaveBeenCalledOnce()
    expect(b.stream(0).signal.aborted).toBe(true)
    await b.stream(0).finished
    b.stream(1).push('failed')
    b.reset()
    await b.stream(1).finished
    expect(r.seen).toEqual(['active'])
    shown = r.changed()
    b.stream(2).push('idle')
    await shown
    expect(r.seen).toEqual(['active', 'idle'])
    b.hold.close()
    expect(b.stream(2).disposed).toHaveBeenCalledOnce()
    expect(b.stopResets).toHaveBeenCalledOnce()
    r.stop()
    expect(b.open).toHaveBeenCalledTimes(3)
  })

  it('reads an ended or failed stream as no state until a reset opens another', async () => {
    const b = bench()
    const r = reader(b.hold)
    let shown = r.changed()
    b.stream(0).push('active')
    await shown
    shown = r.changed()
    b.stream(0).end()
    await shown
    expect(b.hold.getSnapshot()).toEqual({ state: null })
    b.reset()
    shown = r.changed()
    b.stream(1).push('unsupported')
    await shown
    shown = r.changed()
    b.stream(1).fail(new Error('transport closed'))
    await shown
    expect(r.seen).toEqual(['active', null, 'unsupported', null])
    r.stop()
    expect(b.stream(0).disposed).not.toHaveBeenCalled()
    expect(b.stream(1).disposed).not.toHaveBeenCalled()
  })

  it('closes harmlessly before anyone read it', () => {
    const b = bench()
    b.hold.close()
    expect(b.open).not.toHaveBeenCalled()
    expect(b.onReset).not.toHaveBeenCalled()
  })
})
