import { Context } from '@deepseek-ai/cordis'
import type { ISessions, SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import {
  desktopAttention, installAttention, SessionAttentionRelay, type SessionAttentionSink,
} from '../src/client/attention.ts'
import { UiSessionStatus } from '../src/client/status.ts'
import type { DesktopSessionAttentionBridge, SessionReadState } from '../src/types.ts'

const sid = (value: string): SessionId => value as SessionId
const question = (id: SessionId) => ({ key: `question:${id}`, kind: 'question', sessionId: id }) as SessionPendingInteraction
const top = sid('top')
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setup(options: { baseline?: readonly SessionReadState[] } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  let statusListener: ((id: SessionId, running: boolean) => void) | undefined
  ctx.provide('remote', {
    $on: (_event: string, listener: (id: SessionId, running: boolean) => void) => {
      statusListener = listener
      return () => { statusListener = undefined }
    },
    sessionStatus: { mark: vi.fn() },
  } as never)
  const list = createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
  const sessions: Pick<ISessions, 'list' | 'binding'> = { list, binding: () => undefined }
  const pending = createSnapshotStore<ReadonlyMap<SessionId, SessionPendingInteraction>>(new Map())
  const notify = vi.fn<SessionAttentionSink['notify']>(async () => {})
  const sink: SessionAttentionSink = { notify, subscribe: () => () => {} }
  const status = new UiSessionStatus(ctx, sessions, pending, sink)
  if (options.baseline !== undefined) status.reading.replace(options.baseline)
  installAttention(ctx, status, sessions, sink)
  const row = (id: SessionId, title: string, summary: Partial<SessionSummary> = {}, listed = true) => {
    list.update((draft) => {
      if (listed) draft.ids.push(id)
      draft.byId[id] = { id, displayTitle: title, running: false, retainedBy: {}, blank: false, updatedAt: 1, ...summary }
    })
  }
  const running = (id: SessionId, value: boolean) => { statusListener?.(id, value) }
  const record = (id: SessionId, completedTurn: number, failed = false): SessionReadState =>
    ({ sessionId: id, completedTurn, failed, readTurn: 0, manualUnread: false })
  const ended = (id: SessionId, completedTurn: number, failed = false) => { status.reading.accept(record(id, completedTurn, failed)) }
  const ask = (...ids: SessionId[]) => { pending.set(new Map(ids.map(id => [id, question(id)]))) }
  return { ctx, status, notify, row, running, record, ended, ask }
}

it('records the first reading baseline, then reports completions whichever of the record and the stop arrives last', () => {
  const b = setup()
  b.row(top, 'Example task')
  b.status.reading.replace([b.record(top, 1, true)])
  expect(b.notify).not.toHaveBeenCalled()

  b.running(top, true)
  b.ended(top, 2)
  expect(b.notify).not.toHaveBeenCalled()
  b.running(top, false)
  expect(b.notify).toHaveBeenLastCalledWith({ kind: 'completed', sessionId: top, title: 'Example task' })

  b.running(top, true)
  b.running(top, false)
  expect(b.notify).toHaveBeenCalledOnce()
  b.ended(top, 3, true)
  expect(b.notify).toHaveBeenLastCalledWith({ kind: 'failed', sessionId: top, title: 'Example task' })

  b.ended(top, 3, true)
  b.running(top, true)
  b.running(top, false)
  expect(b.notify).toHaveBeenCalledTimes(2)
})

it('reports a successful turn after an unread failure as completed', () => {
  const b = setup({ baseline: [] })
  b.row(top, 'Example task')
  b.running(top, false)
  b.ended(top, 1, true)
  expect(b.notify).toHaveBeenLastCalledWith({ kind: 'failed', sessionId: top, title: 'Example task' })
  expect(b.status.getSnapshot().get(top)?.completionFailed).toBe(true)

  // A failure followed by another turn before the Session stops reports only the latest turn.
  b.running(top, true)
  b.ended(top, 2, true)
  b.ended(top, 3)
  expect(b.notify).toHaveBeenCalledOnce()
  b.running(top, false)
  expect(b.notify).toHaveBeenLastCalledWith({ kind: 'completed', sessionId: top, title: 'Example task' })
  expect(b.notify).toHaveBeenCalledTimes(2)
})

it('records a baseline that is ready at registration and keeps comparing while reconnecting', () => {
  const b = setup({ baseline: [{ sessionId: top, completedTurn: 4, failed: false, readTurn: 4, manualUnread: false }] })
  b.row(top, 'Example task')
  expect(b.notify).not.toHaveBeenCalled()
  b.status.reading.disconnected()
  b.status.reading.replace([b.record(top, 5)])
  expect(b.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'completed', sessionId: top, title: 'Example task' })
})

it('reports completions of listed top-level Sessions only and pending interactions of every Session', () => {
  const b = setup({ baseline: [] })
  const listedChild = sid('listed-child')
  const catalogChild = sid('catalog-child')
  const unlisted = sid('unlisted-child')
  const fallbackRow = sid('fallback-row')
  b.row(top, 'Parent')
  b.row(listedChild, 'Listed child', { origin: 'subagent', parentId: top })
  b.row(catalogChild, 'Catalog child', { origin: 'subagent', parentId: top }, false)
  b.row(fallbackRow, 'Fallback row', {}, false)
  for (const id of [listedChild, catalogChild, unlisted, fallbackRow]) {
    b.running(id, false)
    b.ended(id, 1)
  }
  expect(b.notify).not.toHaveBeenCalled()

  b.ask(catalogChild, unlisted)
  expect(b.notify.mock.calls).toEqual([
    [{ kind: 'needs-input', sessionId: catalogChild, title: 'Catalog child' }],
    [{ kind: 'needs-input', sessionId: unlisted, title: unlisted }],
  ])
  b.ask(catalogChild)
  b.ask(catalogChild, sid('first-seen-with-question'))
  expect(b.notify).toHaveBeenCalledTimes(2)
})

it('reads the Desktop bridge of protocol version 1 only', () => {
  const bridge: DesktopSessionAttentionBridge = { notify: async () => {}, subscribe: () => () => {} }
  vi.stubGlobal('dshDesktop', { protocolVersion: 1, attention: bridge })
  expect(desktopAttention()).toBe(bridge)
  for (const carrier of [undefined, { protocolVersion: 0, attention: bridge }, { protocolVersion: 1 }]) {
    vi.stubGlobal('dshDesktop', carrier)
    expect(desktopAttention()).toBeUndefined()
  }
})

it('stops observing when the plugin is disposed', async () => {
  const b = setup({ baseline: [] })
  b.row(top, 'Example task')
  await b.ctx.fiber.dispose()
  b.running(top, false)
  b.status.reading.accept(b.record(top, 1))
  expect(b.notify).not.toHaveBeenCalled()
})

it('reports a rejected request without stopping later requests', async () => {
  const b = setup({ baseline: [] })
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const rejected = Promise.reject(new Error('bridge closed'))
  b.notify.mockReturnValueOnce(rejected)
  b.row(top, 'Example task')
  b.ask(top)
  await rejected.catch(() => {})
  expect(warning).toHaveBeenCalledExactlyOnceWith('session-status: attention request failed', expect.any(Error))
  b.running(top, false)
  b.ended(top, 1)
  expect(b.notify).toHaveBeenLastCalledWith({ kind: 'completed', sessionId: top, title: 'Example task' })
})

it('relays reminders to the attached sink and its clicks to every subscriber until it is detached', async () => {
  const relay = new SessionAttentionRelay()
  await expect(relay.notify({ kind: 'completed', sessionId: top, title: 'Example task' })).resolves.toBeUndefined()

  let click: ((sessionId: SessionId) => void) | undefined
  const unsubscribe = vi.fn()
  const notify = vi.fn<SessionAttentionSink['notify']>(async () => {})
  const detach = relay.attach({ notify, subscribe: (listener) => { click = listener; return unsubscribe } })
  const opened: SessionId[] = []
  const stop = relay.subscribe((sessionId) => { opened.push(sessionId) })
  await relay.notify({ kind: 'failed', sessionId: top, title: 'Example task' })
  expect(notify).toHaveBeenCalledExactlyOnceWith({ kind: 'failed', sessionId: top, title: 'Example task' })
  click?.(top)
  stop()
  click?.(sid('after-unsubscribe'))
  expect(opened).toEqual([top])

  const replacement = vi.fn<SessionAttentionSink['notify']>(async () => {})
  const detachReplacement = relay.attach({ notify: replacement, subscribe: () => () => {} })
  detach()
  expect(unsubscribe).toHaveBeenCalledOnce()
  await relay.notify({ kind: 'completed', sessionId: top, title: 'Example task' })
  expect(replacement).toHaveBeenCalledOnce()
  detachReplacement()
  await relay.notify({ kind: 'completed', sessionId: top, title: 'Example task' })
  expect(replacement).toHaveBeenCalledOnce()
  expect(notify).toHaveBeenCalledOnce()
})
