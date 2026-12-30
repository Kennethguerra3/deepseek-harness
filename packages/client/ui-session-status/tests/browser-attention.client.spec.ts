// @vitest-environment jsdom
/** Browser notifications for Session reminders: when they appear, what a click does, and when the permission is asked. */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserAttentionPreferences } from '../src/client/attention-preference.ts'
import { createBrowserAttentionPreferences } from '../src/client/attention-preference.ts'
import {
  BrowserAttention, currentBrowserEnvironment, type BrowserAttentionEnvironment, type BrowserNotification,
} from '../src/client/browser-attention.ts'
import type { DesktopSessionAttentionKind } from '../src/types.ts'

const sid = (value: string): SessionId => value as SessionId
const top = sid('top')
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

/** A scripted Notification constructor whose permission prompt the test settles. */
function notificationApi(initial: NotificationPermission) {
  let permission = initial
  let failure: Error | undefined
  const created: FakeNotification[] = []
  const prompts: PromiseWithResolvers<NotificationPermission>[] = []
  class FakeNotification implements BrowserNotification {
    static get permission(): NotificationPermission { return permission }
    static requestPermission = vi.fn((): Promise<NotificationPermission> => {
      const prompt = Promise.withResolvers<NotificationPermission>()
      prompts.push(prompt)
      return prompt.promise
    })

    onclick: ((event: Event) => void) | null = null
    onclose: ((event: Event) => void) | null = null
    onerror: ((event: Event) => void) | null = null
    closed = false

    constructor(readonly title: string, readonly options: NotificationOptions) {
      if (failure !== undefined) throw failure
      created.push(this)
    }

    close(): void { this.closed = true }
  }
  const answer = async (next: NotificationPermission): Promise<void> => {
    permission = next
    prompts.shift()?.resolve(next)
    await Promise.resolve()
  }
  return {
    Api: FakeNotification, created, prompts, answer,
    setPermission: (next: NotificationPermission) => { permission = next },
    failWith: (error: Error) => { failure = error },
  }
}

function setup(options: { permission?: NotificationPermission; enabled?: boolean; secure?: boolean; api?: boolean } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const api = notificationApi(options.permission ?? 'granted')
  let focused = false
  const focusListeners = new Set<() => void>()
  const focus = vi.fn()
  const environment: BrowserAttentionEnvironment = {
    notifications: options.api === false ? undefined : api.Api,
    secure: options.secure ?? true,
    focused: () => focused,
    focus,
    onFocus: (listener) => {
      focusListeners.add(listener)
      return () => { focusListeners.delete(listener) }
    },
  }
  const preferences = createSnapshotStore<BrowserAttentionPreferences>({ enabled: options.enabled ?? true })
  const body = (kind: DesktopSessionAttentionKind): string => `body:${kind}`
  const attention = new BrowserAttention(ctx, preferences, body, environment)
  const notify = (kind: DesktopSessionAttentionKind, sessionId: SessionId = top, title = 'Example task') =>
    attention.notify({ kind, sessionId, title })
  const focusWindow = (): void => { for (const listener of focusListeners) listener() }
  return {
    ctx, api, attention, environment, preferences, notify, focus, focusWindow, focusListeners,
    setFocused: (value: boolean) => { focused = value },
  }
}

it('shows a reminder only while turned on, granted, and the tab is in the background', async () => {
  const off = setup({ enabled: false })
  await off.notify('completed')
  const prompt = setup({ permission: 'default' })
  await prompt.notify('completed')
  const focused = setup()
  focused.setFocused(true)
  await focused.notify('completed')
  expect([off, prompt, focused].flatMap(b => b.api.created)).toEqual([])

  const b = setup()
  const title = `  ${'a'.repeat(99)}😀tail  `
  await expect(b.notify('needs-input', top, title)).resolves.toBeUndefined()
  expect(b.api.created).toHaveLength(1)
  expect(b.api.created[0]).toMatchObject({ title: `${'a'.repeat(99)}😀`, options: { body: 'body:needs-input', tag: top } })
})

it('replaces a reminder of another kind and skips one of the same kind', async () => {
  const b = setup()
  await b.notify('completed')
  await b.notify('completed')
  expect(b.api.created).toHaveLength(1)
  await b.notify('failed')
  expect(b.api.created.map(n => [n.options.body, n.closed])).toEqual([['body:completed', true], ['body:failed', false]])
  // The replaced notification no longer reports anything.
  expect(b.api.created[0]!.onclick).toBeNull()
})

it('focuses the tab, closes every reminder, and reports the clicked Session', async () => {
  const b = setup()
  const opened: SessionId[] = []
  const unsubscribe = b.attention.subscribe((sessionId) => { opened.push(sessionId) })
  await b.notify('completed', sid('one'))
  await b.notify('needs-input', sid('two'))
  const [one, two] = b.api.created
  two!.onclick?.(new Event('click'))
  expect(b.focus).toHaveBeenCalledOnce()
  expect(opened).toEqual([sid('two')])
  expect([one!.closed, two!.closed]).toEqual([true, true])

  unsubscribe()
  await b.notify('completed', sid('three'))
  b.api.created[2]!.onclick?.(new Event('click'))
  expect(opened).toEqual([sid('two')])
})

it('closes the oldest reminder when a ninth one appears', async () => {
  const b = setup()
  for (let index = 0; index < 9; index++) await b.notify('completed', sid(`s${index}`))
  expect(b.api.created.map(n => n.closed)).toEqual([true, false, false, false, false, false, false, false, false])
})

it('forgets reminders the browser closed or failed to show, and closes the rest on focus and disposal', async () => {
  const b = setup()
  await b.notify('completed', sid('closed'))
  await b.notify('completed', sid('failed'))
  const [closed, failed] = b.api.created
  closed!.onclose?.(new Event('close'))
  failed!.onerror?.(new Event('error'))
  // A forgotten reminder of the same kind no longer blocks a new one.
  await b.notify('completed', sid('closed'))
  expect(b.api.created).toHaveLength(3)
  expect([closed!.closed, failed!.closed]).toEqual([false, false])

  b.focusWindow()
  expect(b.api.created[2]!.closed).toBe(true)

  await b.notify('failed', sid('live'))
  await b.ctx.fiber.dispose()
  expect(b.api.created[3]!.closed).toBe(true)
  expect(b.focusListeners.size).toBe(0)
})

it('skips a reminder when the browser cannot construct a notification', async () => {
  const b = setup()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const failure = new TypeError('Illegal constructor')
  b.api.failWith(failure)
  await expect(b.notify('completed')).resolves.toBeUndefined()
  expect(warning).toHaveBeenCalledExactlyOnceWith('session-status: browser notification unavailable', failure)
  expect(b.api.created).toEqual([])
})

it('asks for the permission only when the switch turns reminders on without it', async () => {
  const b = setup({ permission: 'default', enabled: false })
  const states = [b.attention.state.getSnapshot()]
  b.attention.state.subscribe(() => { states.push(b.attention.state.getSnapshot()) })
  expect(states[0]).toEqual({ availability: 'available', permission: 'default', enabled: false, requesting: false })
  expect(b.api.Api.requestPermission).not.toHaveBeenCalled()

  b.attention.setEnabled(true)
  b.attention.setEnabled(true)
  expect(b.api.Api.requestPermission).toHaveBeenCalledOnce()
  expect(b.attention.state.getSnapshot().requesting).toBe(true)
  await b.api.answer('denied')
  await vi.waitFor(() => { expect(b.attention.state.getSnapshot().requesting).toBe(false) })
  expect(b.attention.state.getSnapshot()).toEqual({ availability: 'available', permission: 'denied', enabled: false, requesting: false })

  b.attention.setEnabled(true)
  await b.api.answer('granted')
  await vi.waitFor(() => { expect(b.attention.state.getSnapshot()).toMatchObject({ permission: 'granted', enabled: true }) })
  expect(b.preferences.getSnapshot()).toEqual({ enabled: true })

  b.attention.setEnabled(false)
  expect(b.attention.state.getSnapshot()).toMatchObject({ permission: 'granted', enabled: false })
  b.attention.setEnabled(true)
  expect(b.api.Api.requestPermission).toHaveBeenCalledTimes(2)
  expect(b.preferences.getSnapshot()).toEqual({ enabled: true })
})

it('reports a failed permission request and leaves reminders off', async () => {
  const b = setup({ permission: 'default', enabled: false })
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const failure = new Error('prompt closed')
  b.attention.setEnabled(true)
  b.api.prompts.shift()!.reject(failure)
  await vi.waitFor(() => { expect(b.attention.state.getSnapshot().requesting).toBe(false) })
  expect(warning).toHaveBeenCalledExactlyOnceWith('session-status: notification permission request failed', failure)
  expect(b.attention.state.getSnapshot().enabled).toBe(false)
})

it('re-reads the permission when the window regains focus and keeps the state reference otherwise', () => {
  const b = setup({ permission: 'granted' })
  const before = b.attention.state.getSnapshot()
  b.focusWindow()
  expect(b.attention.state.getSnapshot()).toBe(before)
  b.api.setPermission('denied')
  b.focusWindow()
  expect(b.attention.state.getSnapshot()).toMatchObject({ permission: 'denied', enabled: true })
})

it.each([
  [{ secure: false }, 'insecure'],
  [{ secure: false, api: false }, 'insecure'],
  [{ api: false }, 'unsupported'],
] as const)('offers nothing in an unavailable window: %o', async (options, availability) => {
  const b = setup(options)
  expect(b.attention.state.getSnapshot()).toEqual({ availability, permission: 'default', enabled: true, requesting: false })
  expect(b.focusListeners.size).toBe(0)
  b.attention.setEnabled(true)
  await b.notify('completed')
  expect(b.api.Api.requestPermission).not.toHaveBeenCalled()
  expect(b.api.created).toEqual([])
})

it('reads the current window', () => {
  const api = notificationApi('granted')
  vi.stubGlobal('Notification', api.Api)
  vi.stubGlobal('isSecureContext', false)
  const environment = currentBrowserEnvironment()
  expect(environment).toMatchObject({ notifications: api.Api, secure: false })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  expect(environment.focused()).toBe(true)
  hasFocus.mockReturnValue(false)
  expect(environment.focused()).toBe(false)
  const focus = vi.spyOn(window, 'focus').mockImplementation(() => {})
  environment.focus()
  expect(focus).toHaveBeenCalledOnce()
  const listener = vi.fn()
  const stop = environment.onFocus(listener)
  window.dispatchEvent(new Event('focus'))
  stop()
  window.dispatchEvent(new Event('focus'))
  expect(listener).toHaveBeenCalledOnce()

  vi.unstubAllGlobals()
  expect(currentBrowserEnvironment()).toMatchObject({ notifications: undefined })
})

it('stores the browser choice per browser, off by default', () => {
  expect(createBrowserAttentionPreferences().getSnapshot()).toEqual({ enabled: false })
  createBrowserAttentionPreferences().set({ enabled: true })
  expect(createBrowserAttentionPreferences().getSnapshot()).toEqual({ enabled: true })
})

it.each([
  ['null', 'null'],
  ['a non-object', '"on"'],
  ['a non-boolean enabled', '{"enabled":"yes"}'],
  ['a missing enabled', '{}'],
])('reads a stored choice holding %s as off and overwrites it', (_label, stored) => {
  localStorage.setItem('dsh.sessionAttention.preferences', stored)
  expect(createBrowserAttentionPreferences().getSnapshot()).toEqual({ enabled: false })
  expect(localStorage.getItem('dsh.sessionAttention.preferences')).toBe('{"enabled":false}')
})
