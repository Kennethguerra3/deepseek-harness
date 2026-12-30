/** The Host sleep hold state, streamed only while the settings row is on screen. */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { PowerInhibitState } from '../types.ts'

/** One open Host stream of sleep hold states. */
export interface PowerStateStream extends AsyncIterable<PowerInhibitState> {
  /** Close the stream. */
  dispose(): void
}

/** What the row reads: null before the first state and after the stream ended. */
export interface PowerStateSnapshot {
  readonly state: PowerInhibitState | null
}

/** One open stream and the controller that aborts it. */
interface Reading {
  readonly abort: AbortController
  readonly stream: PowerStateStream
}

/**
 * Sleep hold state for the row. The first reader opens the Host stream and the last one closes it; a connection reset
 * opens a new stream, because the old one no longer delivers.
 */
export class PowerStateFeed implements ObservableSnapshot<PowerStateSnapshot> {
  private snapshot: PowerStateSnapshot = { state: null }
  private readonly readers = new Set<() => void>()
  private reading: Reading | undefined
  private stopResets: (() => void) | undefined

  /**
   * @param open - opens the Host stream; the signal closes it.
   * @param onReset - subscribes to connection resets and returns the unsubscribe function.
   */
  constructor(
    private readonly open: (signal: AbortSignal) => PowerStateStream,
    private readonly onReset: (listener: () => void) => () => void,
  ) {}

  /** @returns the current state snapshot. */
  getSnapshot = (): PowerStateSnapshot => this.snapshot

  /**
   * Read the state; the first reader opens the stream.
   * @param reader - called after each change.
   * @returns the function that stops reading.
   */
  subscribe = (reader: () => void): (() => void) => {
    this.readers.add(reader)
    if (this.readers.size === 1) {
      this.stopResets = this.onReset(() => { this.reopen() })
      this.reopen()
    }
    return () => {
      if (this.readers.delete(reader) && this.readers.size === 0) this.close()
    }
  }

  /** Stop every reader and close the stream. */
  close(): void {
    this.readers.clear()
    this.stopResets?.()
    this.stopResets = undefined
    this.stop()
  }

  private stop(): void {
    const reading = this.reading
    this.reading = undefined
    reading?.abort.abort()
    reading?.stream.dispose()
  }

  private reopen(): void {
    this.stop()
    const abort = new AbortController()
    const reading: Reading = { abort, stream: this.open(abort.signal) }
    this.reading = reading
    void this.pump(reading)
  }

  private async pump(reading: Reading): Promise<void> {
    try {
      for await (const state of reading.stream) {
        if (this.reading !== reading) return
        this.show(state)
      }
    } catch (_ended) {
      // A failed stream reads as an ended one; the next reset or first reader opens another.
    }
    if (this.reading !== reading) return
    this.reading = undefined
    this.show(null)
  }

  private show(state: PowerInhibitState | null): void {
    this.snapshot = { state }
    for (const reader of [...this.readers]) reader()
  }
}
