/**
 * Host half of the sleep hold settings row: the `powerInhibitUi` Remote that streams what the hold is doing. The
 * switch itself writes the `power-inhibit` entry's live `enabled` field through the settings forms.
 * @module @deepseek-ai/dsh-client-ui-settings-power
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-power-inhibit'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { PowerInhibitState } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Remote that serves the sleep hold settings row; present while the sleep hold service is mounted. */
    powerInhibitUi: PowerInhibitUi
  }
}

/** Streams the sleep hold state to each browser that shows the settings row. */
export default class PowerInhibitUi extends TypertRemoteService {
  static inject = ['powerInhibit']

  private closing = false
  private readonly wakers = new Set<() => void>()

  /** @param ctx - Host context with the sleep hold service. */
  constructor(ctx: Context) {
    super(ctx, 'powerInhibitUi')
    ctx.on('power-inhibit/state', () => { this.wake() })
    ctx.effect(() => () => {
      this.closing = true
      this.wake()
    }, 'power-inhibit-ui: end state streams')
  }

  /**
   * Follow the sleep hold state: the current state first, then each change.
   * @param signal - follower lifetime.
   * @returns states until the follower leaves or the service stops.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<PowerInhibitState> {
    let changed = Promise.withResolvers<undefined>()
    const wake = (): void => { changed.resolve(undefined) }
    this.wakers.add(wake)
    signal.addEventListener('abort', wake, { once: true })
    try {
      let sent: PowerInhibitState | undefined
      while (!this.closing && !signal.aborted) {
        const state = this.ctx.powerInhibit.state
        if (state !== sent) {
          sent = state
          yield state
        }
        await changed.promise
        changed = Promise.withResolvers<undefined>()
      }
    } finally {
      this.wakers.delete(wake)
      signal.removeEventListener('abort', wake)
    }
  }

  private wake(): void {
    for (const wake of this.wakers) wake()
  }
}
