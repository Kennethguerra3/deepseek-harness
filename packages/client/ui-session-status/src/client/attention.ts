/** Desktop-only Session reminder requests derived from the status table and the Host reading records. */
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DesktopSessionAttentionBridge, DesktopSessionAttentionKind } from '../types.ts'
import type { SessionReadModel } from './model.ts'
import type { UiSessionStatus } from './status.ts'

/**
 * Request Desktop reminders for transitions observed after registration; the shell owns focus and presentation.
 * A completion is reported from the reading record: once its completed turn passes the last one reported and the
 * status table shows the Session stopped, whichever of the two arrives last. The first reading baseline only records
 * the completed turns. Completions are reported for listed top-level Sessions only; a pending interaction is reported
 * for any Session, subagent Sessions included.
 * @param ctx - Client plugin whose disposal releases the observer.
 * @param status - Status table and its reading records.
 * @param sessions - Session catalog that supplies list membership, origin, and titles.
 */
export function installDesktopAttention(
  ctx: Context,
  status: Pick<UiSessionStatus, 'getSnapshot' | 'subscribe'> & { readonly reading: Pick<SessionReadModel, 'state'> },
  sessions: Pick<ISessions, 'list'>,
): void {
  const carrier = (globalThis as typeof globalThis & {
    dshDesktop?: { readonly protocolVersion: number; readonly attention?: DesktopSessionAttentionBridge }
  }).dshDesktop
  const attention = carrier?.protocolVersion === 1 ? carrier.attention : undefined
  if (attention === undefined) return
  const request = (kind: DesktopSessionAttentionKind, sessionId: SessionId, title: string): void => {
    attention.notify({ kind, sessionId, title }).catch((error: unknown) => {
      console.warn('desktop session: attention request failed', error)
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
  }, 'session-status: desktop attention')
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
