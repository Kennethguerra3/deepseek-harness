/**
 * Session reminder requests derived from the status table and the Host reading records. This module decides when to
 * remind; a {@link SessionAttentionSink}, the Desktop preload bridge or the browser Notification API, decides how.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  DesktopSessionAttentionBridge, DesktopSessionAttentionKind, DesktopSessionAttentionRequest,
} from '../types.ts'
import type { SessionReadModel } from './model.ts'
import type { UiSessionStatus } from './status.ts'

/** Presents Session reminders for one Client window and reports the ones the person clicked. */
export interface SessionAttentionSink {
  /**
   * Present or skip a reminder; the sink owns focus checks and presentation.
   * @param request - Session transition to present.
   * @returns settles once the reminder is presented or skipped; a rejection is reported and later requests continue.
   */
  notify(request: DesktopSessionAttentionRequest): Promise<void>
  /**
   * Observe reminder clicks that ask this window to open a Session.
   * @param listener - receives the Session whose reminder was clicked.
   * @returns unsubscribe.
   */
  subscribe(listener: (sessionId: SessionId) => void): () => void
}

/**
 * Stable sink for the plugin lifetime that forwards to the sink attached now: reminders go to it, and its clicks reach
 * every subscriber. Without an attached sink, reminders are skipped. Detach a sink before attaching another.
 */
export class SessionAttentionRelay implements SessionAttentionSink {
  private target: SessionAttentionSink | undefined
  private readonly listeners = new Set<(sessionId: SessionId) => void>()

  /**
   * Forward a reminder to the attached sink.
   * @param request - Session transition to present.
   * @returns the attached sink's result; resolves at once when none is attached.
   */
  notify(request: DesktopSessionAttentionRequest): Promise<void> {
    return this.target === undefined ? Promise.resolve() : this.target.notify(request)
  }

  /**
   * Observe clicks on the reminders of every sink attached while subscribed.
   * @param listener - receives the Session whose reminder was clicked.
   * @returns unsubscribe.
   */
  subscribe(listener: (sessionId: SessionId) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Send reminders to `target` and forward its clicks until the returned disposer runs.
   * @param target - Sink that presents reminders.
   * @returns detach.
   */
  attach(target: SessionAttentionSink): () => void {
    this.target = target
    const unsubscribe = target.subscribe((sessionId) => {
      for (const listener of [...this.listeners]) listener(sessionId)
    })
    return () => {
      unsubscribe()
      if (this.target === target) this.target = undefined
    }
  }
}

/**
 * Read the Desktop preload bridge for Session reminders.
 * @returns the bridge of a protocol-1 Desktop shell; undefined in a browser or under another protocol version.
 */
export function desktopAttention(): SessionAttentionSink | undefined {
  const carrier = (globalThis as typeof globalThis & {
    dshDesktop?: { readonly protocolVersion: number; readonly attention?: DesktopSessionAttentionBridge }
  }).dshDesktop
  return carrier?.protocolVersion === 1 ? carrier.attention : undefined
}

/**
 * Send reminders to `sink` for transitions observed after registration.
 * A completion is reported from the reading record: once its completed turn passes the last one reported and the
 * status table shows the Session stopped, whichever of the two arrives last. The first reading baseline only records
 * the completed turns. Completions are reported for listed top-level Sessions only; a pending interaction is reported
 * for any Session, subagent Sessions included.
 * @param ctx - Client plugin whose disposal releases the observer.
 * @param status - Status table and its reading records.
 * @param sessions - Session catalog that supplies list membership, origin, and titles.
 * @param sink - Presents each reminder.
 */
export function installAttention(
  ctx: Context,
  status: Pick<UiSessionStatus, 'getSnapshot' | 'subscribe'> & { readonly reading: Pick<SessionReadModel, 'state'> },
  sessions: Pick<ISessions, 'list'>,
  sink: Pick<SessionAttentionSink, 'notify'>,
): void {
  const request = (kind: DesktopSessionAttentionKind, sessionId: SessionId, title: string): void => {
    sink.notify({ kind, sessionId, title }).catch((error: unknown) => {
      console.warn('session-status: attention request failed', error)
    })
  }
  ctx.effect(() => {
    const reading = status.reading.state
    let previous = status.getSnapshot()
    let baselined = false
    // Last completed turn already reported, or recorded by the first baseline, per Session.
    const reported = new Map<SessionId, number>()
    const observe = (): void => {
      const list = sessions.list.getSnapshot()
      const current = status.getSnapshot()
      for (const [sessionId, next] of current) {
        const before = previous.get(sessionId)
        if (before === undefined || before.pendingInteraction !== undefined || next.pendingInteraction === undefined) continue
        // A subagent Session that the catalog has not listed yet has no display title, so its id names it.
        request('needs-input', sessionId, list.byId[sessionId]?.displayTitle ?? sessionId)
      }
      previous = current
      const snapshot = reading.getSnapshot()
      if (!snapshot.ready && !baselined) return
      const records = Object.values(snapshot.items)
      if (!baselined) {
        baselined = true
        for (const record of records) reported.set(record.sessionId, record.completedTurn)
        return
      }
      for (const record of records) {
        if (record.completedTurn <= (reported.get(record.sessionId) ?? 0)) continue
        if (current.get(record.sessionId)?.running !== false) continue
        const title = topLevelTitle(list, record.sessionId)
        if (title === undefined) continue
        reported.set(record.sessionId, record.completedTurn)
        request(record.failed ? 'failed' : 'completed', record.sessionId, title)
      }
    }
    const disposeStatus = status.subscribe(observe)
    const disposeReading = reading.subscribe(observe)
    observe()
    return () => {
      disposeStatus()
      disposeReading()
    }
  }, 'session-status: attention')
}

/**
 * Display title of a Session listed by the Host and not created as a subagent.
 * @returns undefined for a subagent Session or one the Host list does not contain.
 */
function topLevelTitle(list: SessionListState, sessionId: SessionId): string | undefined {
  const row = list.byId[sessionId]
  if (row === undefined || row.origin === 'subagent' || !list.ids.includes(sessionId)) return undefined
  return row.displayTitle
}
