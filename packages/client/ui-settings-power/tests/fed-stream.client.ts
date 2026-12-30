/** A Host state stream the browser-side tests feed by hand. */

import { vi, type Mock } from 'vitest'
import type { PowerStateStream } from '../src/client/power-state.ts'
import type { PowerInhibitState } from '../src/types.ts'

/** A hand-fed stream: states, an end, a failure, the disposal the reader asks for, and when the reader stopped. */
export interface FedStream extends PowerStateStream {
  /** The signal the reader opened the stream with. */
  readonly signal: AbortSignal
  /** Called once for each disposal the reader asked for. */
  readonly disposed: Mock<() => void>
  /** Settles once the reader stopped iterating, whatever the reason. */
  readonly finished: Promise<undefined>
  /** Deliver one state. */
  push(state: PowerInhibitState): void
  /** End the stream. */
  end(): void
  /** End the stream with a failure. */
  fail(error: unknown): void
}

/**
 * Open a hand-fed stream; disposing it ends it once the queued states are read.
 * @param signal - the signal the reader opened the stream with.
 * @returns the stream and its controls.
 */
export function feed(signal: AbortSignal): FedStream {
  const queue: PowerInhibitState[] = []
  const finished = Promise.withResolvers<undefined>()
  let wake: PromiseWithResolvers<undefined> | undefined
  let ended = false
  let failure: { readonly error: unknown } | undefined
  const nudge = (): void => { wake?.resolve(undefined) }
  const stream: FedStream = {
    signal,
    disposed: vi.fn<() => void>(),
    finished: finished.promise,
    push(state) { queue.push(state); nudge() },
    end() { ended = true; nudge() },
    fail(error) { failure = { error }; nudge() },
    dispose() { stream.disposed(); ended = true; nudge() },
    async *[Symbol.asyncIterator]() {
      try {
        while (true) {
          const next = queue.shift()
          if (next !== undefined) {
            yield next
            continue
          }
          if (failure !== undefined) throw failure.error
          if (ended) return
          wake = Promise.withResolvers<undefined>()
          await wake.promise
        }
      } finally {
        finished.resolve(undefined)
      }
    },
  }
  return stream
}
