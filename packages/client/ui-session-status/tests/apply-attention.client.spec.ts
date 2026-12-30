// @vitest-environment jsdom
/** The plugin sends Session reminders to the Desktop bridge when one exists and to browser notifications otherwise. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserAttentionRowInjected } from '../src/client/BrowserAttentionRow.tsx'
import { apply } from '../src/client/index.ts'
import type { UiSessionStatus } from '../src/client/status.ts'
import { en, zh } from '../src/client/locales.ts'
import type { DesktopSessionAttentionBridge } from '../src/types.ts'

const sid = (value: string): SessionId => value as SessionId
const question = (id: SessionId) => ({ key: `question:${id}`, kind: 'question', sessionId: id }) as SessionPendingInteraction
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

interface Registration {
  readonly options: { readonly name: string; readonly id: string; readonly locale: string; inject(): BrowserAttentionRowInjected }
  readonly component: unknown
}

function setup() {
  const ctx = new Context()
  roots.push(ctx)
  // jsdom reports no secure context; dsh web runs on localhost or HTTPS.
  vi.stubGlobal('isSecureContext', true)
  ctx.provide('remote', { $on: () => () => {}, sessionStatus: { mark: vi.fn() } } as never)
  ctx.provide('remoteAccess', { whenAccess: () => () => {} } as never)
  const list = createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
  ctx.provide('sessions', { list, binding: () => undefined } as never)
  const pending = createSnapshotStore<ReadonlyMap<SessionId, SessionPendingInteraction>>(new Map())
  ctx.provide('uiSession', { pendingInteractions: pending } as never)
  const injected = new Map<string, () => () => void>()
  const registrations: Registration[] = []
  ctx.provide('slots', {
    provideRoot: () => () => {},
    inject: (key: string, callback: () => () => void) => {
      injected.set(key, callback)
      return () => { injected.delete(key) }
    },
    register: (registration: Registration['options'], component: unknown) => {
      registrations.push({ options: registration, component })
      return () => {}
    },
  } as never)
  const dictionaries = new Map<string, unknown>()
  ctx.provide('locale', {
    register: (ns: string, dicts: unknown) => {
      dictionaries.set(ns, dicts)
      return () => { dictionaries.delete(ns) }
    },
    bind: () => (key: keyof typeof en) => en[key],
  } as never)
  apply(ctx)
  const status = ctx.get('uiSession:sessionStatus') as UiSessionStatus
  // A pending interaction on a Session the table already shows is reported as needing input.
  const ask = (id: SessionId) => {
    list.update((draft) => {
      draft.ids.push(id)
      draft.byId[id] = { id, displayTitle: 'Example task', running: false, retainedBy: {}, blank: false, updatedAt: 1 }
    })
    pending.set(new Map([[id, question(id)]]))
  }
  return { ctx, status, injected, registrations, dictionaries, ask }
}

it('sends reminders to the Desktop bridge and forwards its clicks without offering browser notifications', async () => {
  let click: ((sessionId: SessionId) => void) | undefined
  const unsubscribe = vi.fn()
  const notify = vi.fn<DesktopSessionAttentionBridge['notify']>(async () => {})
  const bridge: DesktopSessionAttentionBridge = {
    notify,
    subscribe: vi.fn((listener: (sessionId: SessionId) => void) => { click = listener; return unsubscribe }),
  }
  vi.stubGlobal('dshDesktop', { protocolVersion: 1, attention: bridge })
  const b = setup()
  expect(b.injected.size).toBe(0)
  expect(b.dictionaries.size).toBe(0)
  const opened: SessionId[] = []
  b.status.attention.subscribe((sessionId) => { opened.push(sessionId) })
  click?.(sid('one'))
  expect(opened).toEqual([sid('one')])
  b.ask(sid('one'))
  b.ask(sid('two'))
  expect(notify).toHaveBeenLastCalledWith({ kind: 'needs-input', sessionId: sid('two'), title: 'Example task' })
  await b.ctx.fiber.dispose()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('registers the browser switch in the Notifications group with its copy', () => {
  const b = setup()
  expect(b.injected.has('settings.general.group.notifications.item')).toBe(true)
  expect(b.dictionaries.get('sessionAttention')).toMatchObject({ en, zh })
  b.injected.get('settings.general.group.notifications.item')!()
  expect(b.registrations).toHaveLength(1)
  const row = b.registrations[0]!
  expect(row.options).toMatchObject({ name: 'settings.general.group.notifications.item', id: 'browser-notifications', locale: 'sessionAttention' })
  // Without a Notification API the row explains that this browser cannot show notifications.
  const face = row.options.inject()
  expect(face.hooks.browserAttention.getSnapshot()).toMatchObject({ availability: 'unsupported', enabled: false })
  face.setEnabled(true)
  expect(face.hooks.browserAttention.getSnapshot().enabled).toBe(false)
})

it('shows a localized browser notification once the switch is on and the tab is in the background', () => {
  const shown: { title: string; options: NotificationOptions }[] = []
  vi.stubGlobal('Notification', class {
    static readonly permission: NotificationPermission = 'granted'
    static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted')
    onclick = null
    onclose = null
    onerror = null
    constructor(title: string, options: NotificationOptions) { shown.push({ title, options }) }
    close(): void {}
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const b = setup()
  b.injected.get('settings.general.group.notifications.item')!()
  const face = b.registrations[0]!.options.inject()
  b.ask(sid('before'))
  expect(shown).toEqual([])
  face.setEnabled(true)
  b.ask(sid('one'))
  expect(shown).toEqual([{ title: 'Example task', options: { body: en['body.needsInput'], tag: sid('one') } }])
})
