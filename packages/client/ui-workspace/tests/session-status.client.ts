/** Test double for `ctx.uiSession.sessionStatus` that scripts the status table, reading readiness, and reminder clicks. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { vi } from 'vitest'

/**
 * Provide `uiSession` and its `sessionStatus` child with an empty table and synchronized reading.
 * @param ctx - bench root Context.
 * @returns the scripted table, readiness, mark command, and reminder clicks.
 */
export function provideSessionStatus(ctx: Context) {
  const table = createSnapshotStore<SessionStatusSnapshot>(new Map())
  const readingReady = createSnapshotStore(true)
  const mark = vi.fn<(sessionId: SessionId, unread: boolean) => Promise<void>>(
    () => Promise.reject(new Error('reading mark not stubbed')),
  )
  const reminderListeners = new Set<(sessionId: SessionId) => void>()
  const attention = {
    subscribe: vi.fn((listener: (sessionId: SessionId) => void) => {
      reminderListeners.add(listener)
      return () => { reminderListeners.delete(listener) }
    }),
  }
  const sessionStatus = {
    getSnapshot: () => table.getSnapshot(),
    subscribe: (listener: () => void) => table.subscribe(listener),
    readingReady,
    mark,
    attention,
  }
  ctx.provide('uiSession', { sessionStatus } as never)
  ctx.provide('uiSession:sessionStatus', sessionStatus as never)
  const setUnread = (sessionId: SessionId, unread: boolean): void => {
    table.set(new Map([[sessionId, {
      running: false, pendingInteraction: undefined, completionUnread: unread, completionFailed: false,
    }]]))
  }
  const clickReminder = (sessionId: SessionId): void => {
    for (const listener of reminderListeners) listener(sessionId)
  }
  return { table, readingReady, mark, setUnread, attention, reminderListeners, clickReminder }
}
