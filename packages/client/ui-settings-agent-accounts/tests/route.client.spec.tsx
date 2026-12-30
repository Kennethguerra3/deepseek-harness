// @vitest-environment jsdom
/**
 * The Claude Code route's card on the Models page and the agent accounts page's empty state: who gets them, the switch,
 * the sign-in it shows, the command and its copy button, and the Host changes they follow.
 */
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSlotRenderer, RemoteError, StaticRemoteAccess, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots, StandardSourceBinding } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AgentAccountEntry, AgentAccountsView, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import type { BundleInfo, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { apply, inject } from '../src/client/index.ts'
import { CLAUDE_CODE_ROUTE_BUNDLE, type RoutePluginManager } from '../src/client/claude-code-route-controller.ts'

afterEach(cleanup)

const CLAUDE = brandString<AgentCliId>('llm-claude-code')
const SUBAGENT = brandString<AgentCliId>('claude-code')
const MANAGER_ACTIONS = new Set(['agentAccounts/list', 'pluginManager/setBundleEnabled'])

type ChangeAnswer = Awaited<ReturnType<RoutePluginManager['setBundleEnabled']>>
type Application = Extract<ChangeAnswer, { ok: true }>['value']['application']

function claude(status: AgentAccountEntry['status'], overrides: Partial<AgentAccountEntry> = {}): AgentAccountEntry {
  return {
    id: CLAUDE, product: 'Claude Code', loginCommand: 'claude auth login', configDirVariable: 'CLAUDE_CONFIG_DIR',
    customConfigDir: false, status, ...overrides,
  }
}

function bundle(overrides: Partial<BundleInfo> = {}): BundleInfo {
  return {
    name: CLAUDE_CODE_ROUTE_BUNDLE, official: true, availability: 'installation', enabled: false, installed: true,
    optional: true, removable: false, rows: [], overrides: [], ...overrides,
  }
}

function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

function failed<T>(): RemoteResult<T> {
  return { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
}

function changed(application: Application): ChangeAnswer {
  return ok({ changed: true, application, stage: 'enable', target: CLAUDE_CODE_ROUTE_BUNDLE })
}

type RootProps = PropsRenderSlots<'settings.section' | 'settings.models.account-routes'> & { close: () => void }

function Root({ renderSlot, close }: RootProps) {
  return (
    <>
      <ul aria-label="Providers">{renderSlot('settings.models.account-routes', {})}</ul>
      <main>{renderSlot('settings.section', { close })}</main>
    </>
  )
}

interface BenchOptions {
  /** Actions the Peer may call; the owner's by default. */
  readonly allowed?: ReadonlySet<string>
  /** Whether the Host serves the plugin manager. */
  readonly manager?: boolean
  /** Whether the Plugins page provides its navigation. */
  readonly navigation?: boolean
}

async function bench({ allowed = MANAGER_ACTIONS, manager = true, navigation = true }: BenchOptions = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.install(createSlotRenderer())
  const absentSession = createSnapshotStore<StandardSourceBinding>({ key: undefined, hooks: {}, keyedHooks: {}, props: {} })
  slots.installScope('session', { current: absentSession, bindingSource: () => absentSession, renderArea: () => null })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  slots.installLocale(locale)
  new StaticRemoteAccess(ctx, action => allowed.has(action))
  const list = vi.fn<() => Promise<RemoteResult<AgentAccountsView>>>()
  const refresh = vi.fn<(id: AgentCliId) => Promise<RemoteResult<AgentAccountEntry>>>()
  const listBundles = vi.fn<RoutePluginManager['listBundles']>()
  const setBundleEnabled = vi.fn<RoutePluginManager['setBundleEnabled']>()
  const remote = new TestRemote(ctx, {
    agentAccounts: { list, refresh },
    ...manager ? { pluginManager: { listBundles, setBundleEnabled } } : {},
  })
  const openList = vi.fn()
  if (navigation) {
    ctx.provide('pluginNavigation', { openBundle: vi.fn(), openItem: vi.fn(), openList, openSection: vi.fn() })
  }
  const close = vi.fn()
  onTestFinished(slots.register({
    name: 'root',
    children: {
      'settings.section': { kind: 'list', scope: 'root' },
      'settings.models.account-routes': { kind: 'list', scope: 'root' },
    },
    inject: () => ({ close }),
  }, Root))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, slots, locale, remote, list, refresh, listBundles, setBundleEnabled, openList, close, fiber }
}

async function card(): Promise<HTMLElement> {
  return await screen.findByRole('listitem', { name: 'Claude Code (subscription)' })
}

describe('the Claude Code route card registration', () => {
  it('registers one card for a Peer that may switch bundles and list the CLIs, until the plugin unloads', async () => {
    const { slots, fiber } = await bench()
    const entries = slots.entries('settings.models.account-routes')
    expect(entries).toHaveLength(1)
    expect(entries[0]!.options).toMatchObject({ id: 'claude-code', order: 0 })
    expect(entries[0]!.locale).toBe('settings.agentAccounts')
    await fiber.dispose()
    expect(slots.entries('settings.models.account-routes')).toEqual([])
  })

  it.each([
    ['no plugin manager', { manager: false }],
    ['a Peer that may not switch bundles', { allowed: new Set(['agentAccounts/list']) }],
    ['a Peer that may not list the CLIs', { allowed: new Set(['pluginManager/setBundleEnabled']) }],
  ] as const)('registers no card for %s', async (_name, options) => {
    const { slots, listBundles } = await bench(options)
    expect(slots.entries('settings.models.account-routes')).toEqual([])
    expect(listBundles).not.toHaveBeenCalled()
  })
})

describe('the Claude Code route card', () => {
  it('shows the switch off with the API-key alternative, then the sign-in once switched on', async () => {
    const { slots, list, listBundles, setBundleEnabled } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    const answer = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    listBundles.mockReturnValueOnce(answer.promise)
    render(slots.renderSlot('root', {}))
    const item = await card()
    expect(within(item).getByRole('heading', { level: 3 }).textContent).toBe('Claude Code (subscription)')
    expect(within(item).getByText('Checking whether Claude Code (subscription) is on…')).toBeTruthy()
    expect(within(item).queryByRole('switch')).toBeNull()
    await act(async () => { answer.resolve(ok([bundle()])) })
    const toggle = within(item).getByRole('switch', { name: 'Use Claude Code (subscription)' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(within(item).getByText(/Chat with Claude through the Claude Code CLI/u)).toBeTruthy()
    expect(within(item).getByText(/To use an Anthropic API key instead, add it with Add model provider/u)).toBeTruthy()
    expect(within(item).queryByRole('button', { name: /Check again/u })).toBeNull()
    // Without a registered CLI there is no status, but the user can already sign in.
    expect(within(item).getByText(/If Claude Code isn't signed in yet, run this command/u)).toBeTruthy()
    expect(within(item).getByText('claude auth login')).toBeTruthy()
    expect(within(item).getByRole('button', { name: 'Copy the sign-in command for Claude Code (subscription)' })).toBeTruthy()

    const change = Promise.withResolvers<ChangeAnswer>()
    setBundleEnabled.mockReturnValueOnce(change.promise)
    fireEvent.click(toggle)
    expect(setBundleEnabled).toHaveBeenCalledExactlyOnceWith(CLAUDE_CODE_ROUTE_BUNDLE, true)
    expect(toggle.hasAttribute('disabled')).toBe(true)
    listBundles.mockResolvedValueOnce(ok([bundle({ enabled: true })]))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-in', method: 'subscription', plan: 'max' })] }))
    await act(async () => { change.resolve(changed('applied')) })
    await within(item).findByText('Signed in · Subscription (max)')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(within(item).queryByText('claude auth login')).toBeNull()
    expect(within(item).queryByRole('alert')).toBeNull()
  })

  it('shows the command and copies it while Claude Code is not signed in', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    onTestFinished(() => {
      if (original === undefined) Reflect.deleteProperty(navigator, 'clipboard')
      else Object.defineProperty(navigator, 'clipboard', original)
    })
    const { slots, list, listBundles } = await bench()
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-out' }, { customConfigDir: true })] }))
    render(slots.renderSlot('root', {}))
    const item = await card()
    await within(item).findByText('Not signed in')
    expect(within(item).getByText(
      'Run this command in a terminal on the computer where dsh runs, choose your Claude subscription, then check again.',
    )).toBeTruthy()
    expect(within(item).getByText(/configuration folder other than the default, set by CLAUDE_CONFIG_DIR/u)).toBeTruthy()
    expect(within(item).getByText('claude auth login')).toBeTruthy()
    const copy = within(item).getByRole('button', { name: 'Copy the sign-in command for Claude Code (subscription)' })
    expect(copy.textContent).toBe('Copy')
    await act(async () => { fireEvent.click(copy) })
    expect(writeText).toHaveBeenCalledExactlyOnceWith('claude auth login')
    expect(copy.textContent).toBe('Copied')
  })

  it.each(['listed beside the route', 'listed alone'])('never shows the sign-in of a Claude Code subagent %s', async (listed) => {
    const { slots, list, listBundles } = await bench()
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    const subagent = claude({ state: 'signed-in', method: 'subscription', plan: 'pro' }, { id: SUBAGENT, customConfigDir: true })
    const alone = listed === 'listed alone'
    list.mockResolvedValue(ok({ accounts: alone ? [subagent] : [subagent, claude({ state: 'signed-out' })] }))
    render(slots.renderSlot('root', {}))
    const item = await card()
    await within(item).findByText(alone ? 'Couldn\'t check the sign-in' : 'Not signed in')
    expect(within(item).queryByText(/Subscription \(pro\)/u)).toBeNull()
    expect(within(item).queryByText(/CLAUDE_CONFIG_DIR/u)).toBeNull()
    const page = within(screen.getByRole('main'))
    expect(page.queryByRole('listitem', { name: 'Claude Code' })).toBeTruthy()
    expect(page.queryByRole('listitem', { name: 'Claude Code (subscription)' }) === null).toBe(alone)
  })

  it('warns that a sign-in it cannot name is not a subscription, and shows the command', async () => {
    const { slots, list, listBundles } = await bench()
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-in' })] }))
    render(slots.renderSlot('root', {}))
    const item = await card()
    const line = await within(item).findByText('Signed in · Other')
    expect(line.previousElementSibling?.getAttribute('data-state')).toBe('warning')
    expect(within(item).getByText(/signed in with something other than a Claude subscription/u)).toBeTruthy()
    expect(within(item).getByText('claude auth login')).toBeTruthy()
  })

  it('warns that an API-key sign-in does not use the subscription', async () => {
    const { slots, list, listBundles } = await bench()
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-in', method: 'api-key' })] }))
    render(slots.renderSlot('root', {}))
    const item = await card()
    await within(item).findByText('Signed in · API key')
    expect(within(item).getByText(/signed in with an API key, which doesn't use your subscription/u)).toBeTruthy()
    expect(within(item).getByText('claude auth login')).toBeTruthy()
  })

  it('checks the sign-in again, or reads the list again while the route has not registered its CLI', async () => {
    const { slots, list, refresh, listBundles } = await bench()
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const item = await card()
    await within(item).findByText('Couldn\'t check the sign-in')
    expect(within(item).getByText(/The sign-in check didn't finish/u)).toBeTruthy()
    const callsBefore = list.mock.calls.length
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'unknown' })] }))
    const button = within(item).getByRole('button', { name: 'Check again: Claude Code (subscription)' })
    await act(async () => { fireEvent.click(button) })
    expect(list.mock.calls.length).toBe(callsBefore + 1)
    expect(refresh).not.toHaveBeenCalled()
    expect(within(item).getByText('Couldn\'t check the sign-in')).toBeTruthy()

    const answer = Promise.withResolvers<RemoteResult<AgentAccountEntry>>()
    refresh.mockReturnValueOnce(answer.promise)
    fireEvent.click(button)
    expect(refresh).toHaveBeenCalledExactlyOnceWith(CLAUDE)
    expect(within(item).getByText('Checking…')).toBeTruthy()
    expect(button.hasAttribute('disabled')).toBe(true)
    await act(async () => { answer.resolve(failed()) })
    expect(within(item).getByRole('alert').textContent).toBe('Couldn\'t check again. The status shown is from the last check.')
  })

  it('reports a failed read with a retry', async () => {
    const { slots, list, listBundles } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValueOnce(failed())
    render(slots.renderSlot('root', {}))
    const item = await card()
    const alert = await within(item).findByRole('alert')
    expect(within(alert).getByText('Couldn\'t read whether Claude Code (subscription) is on.')).toBeTruthy()
    listBundles.mockResolvedValueOnce(ok([bundle()]))
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Retry' })) })
    expect(within(item).queryByRole('alert')).toBeNull()
    expect(within(item).getByRole('switch')).toBeTruthy()
  })

  it('says when the installation lacks the route, and locks a switch the installation manages', async () => {
    const { slots, list, listBundles } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValueOnce(ok([]))
    const view = render(slots.renderSlot('root', {}))
    const item = await card()
    await within(item).findByText('This dsh installation doesn\'t include Claude Code (subscription).')
    expect(within(item).queryByRole('switch')).toBeNull()
    view.unmount()

    const { slots: lockedSlots, list: lockedList, listBundles: lockedBundles } = await bench()
    lockedList.mockResolvedValue(ok({ accounts: [] }))
    lockedBundles.mockResolvedValueOnce(ok([bundle({ readOnlyReason: 'management-required' })]))
    render(lockedSlots.renderSlot('root', {}))
    const locked = await card()
    await within(locked).findByText('This dsh installation manages this switch, so it can\'t be changed here.')
    expect(within(locked).getByRole('switch').hasAttribute('disabled')).toBe(true)
  })

  it.each([
    ['restart-required', 'Restart dsh to finish switching Claude Code (subscription).', false],
    ['overridden', /a higher-priority configuration overrides it/u, false],
    ['failed', 'Couldn\'t switch Claude Code (subscription). Try again, or switch it from Plugins.', true],
  ] as const)('says what a switch that was %s left to do', async (application, text, error) => {
    const { slots, list, listBundles, setBundleEnabled } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValue(ok([bundle()]))
    render(slots.renderSlot('root', {}))
    const item = await card()
    setBundleEnabled.mockResolvedValueOnce(changed(application))
    await act(async () => { fireEvent.click(await within(item).findByRole('switch')) })
    const notice = within(item).getByText(text)
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.className.includes('error')).toBe(error)
  })

  it('reads the switch and the sign-ins again when the Host says plugins, adapters, or the connection changed', async () => {
    const { ctx, slots, remote, list, listBundles } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValue(ok([bundle()]))
    render(slots.renderSlot('root', {}))
    const item = await card()
    await within(item).findByRole('switch')
    const lists = list.mock.calls.length
    const reads = listBundles.mock.calls.length
    await act(async () => { remote.emit('plugin-manager/changed', [{ reason: 'enable' }]) })
    expect(list.mock.calls.length).toBe(lists + 1)
    expect(listBundles.mock.calls.length).toBe(reads + 1)
    await act(async () => { remote.emit('llm/adapters-updated', []) })
    expect(list.mock.calls.length).toBe(lists + 2)
    expect(listBundles.mock.calls.length).toBe(reads + 1)
    await act(async () => { ctx.emit('connection/reset') })
    expect(list.mock.calls.length).toBe(lists + 3)
    expect(listBundles.mock.calls.length).toBe(reads + 2)
  })
})

describe('the route on the agent accounts page', () => {
  it.each([
    ['an API key', { state: 'signed-in', method: 'api-key' }, 'Signed in', 'warning', /signed in with an API key, which doesn't use your subscription/u, true],
    ['another method', { state: 'signed-in' }, 'Signed in', 'warning', /signed in with something other than a Claude subscription/u, true],
    ['no sign-in', { state: 'signed-out' }, 'Not signed in', 'error', /choose your Claude subscription, then check again/u, true],
    ['an unfinished check', { state: 'unknown' }, 'Couldn\'t check the sign-in', 'warning', /The sign-in check didn't finish/u, false],
    ['a missing CLI', { state: 'not-installed' }, 'Not installed', 'idle', /isn't installed on the computer/u, false],
    ['a CLI that cannot report', { state: 'unverifiable' }, 'Installed, sign-in can\'t be checked', 'idle', /has no command that reports/u, true],
    ['a subscription', { state: 'signed-in', method: 'subscription', plan: 'max' }, 'Signed in', 'done', undefined, false],
  ] as const)('describes %s as the route sees it, not as a subagent', async (_name, status, state, dot, hint, command) => {
    const { slots, list, listBundles } = await bench()
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    list.mockResolvedValue(ok({ accounts: [claude(status)] }))
    render(slots.renderSlot('root', {}))
    const item = await within(screen.getByRole('main')).findByRole('listitem', { name: 'Claude Code (subscription)' })
    expect(within(item).getByText(state).previousElementSibling?.getAttribute('data-state')).toBe(dot)
    if (hint !== undefined) expect(within(item).getByText(hint)).toBeTruthy()
    expect(within(item).queryByText('claude auth login') !== null).toBe(command)
    expect(within(item).queryByText(/subagent|Runs bill/iu)).toBeNull()
  })

  it('stops calling the Host when the plugin unloads while a switch is running', async () => {
    const { slots, list, listBundles, setBundleEnabled, fiber } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValue(ok([bundle()]))
    render(slots.renderSlot('root', {}))
    const change = Promise.withResolvers<ChangeAnswer>()
    setBundleEnabled.mockReturnValueOnce(change.promise)
    fireEvent.click(await within(await card()).findByRole('switch'))
    const lists = list.mock.calls.length
    const reads = listBundles.mock.calls.length
    await act(async () => { await fiber.dispose() })
    await act(async () => { change.resolve(changed('applied')) })
    expect(list.mock.calls.length).toBe(lists)
    expect(listBundles.mock.calls.length).toBe(reads)
  })
})

describe('the agent accounts page with no CLI registered', () => {
  it('turns the route on, after which its CLI is read again', async () => {
    const { slots, list, listBundles, setBundleEnabled } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValue(ok([bundle()]))
    render(slots.renderSlot('root', {}))
    const page = screen.getByRole('main')
    const enable = await within(page).findByRole('button', { name: 'Turn on Claude Code (subscription)' })
    expect(within(page).getByText(/Turn on Claude Code \(subscription\) to chat with your Claude subscription/u)).toBeTruthy()
    const change = Promise.withResolvers<ChangeAnswer>()
    setBundleEnabled.mockReturnValueOnce(change.promise)
    fireEvent.click(enable)
    expect(setBundleEnabled).toHaveBeenCalledExactlyOnceWith(CLAUDE_CODE_ROUTE_BUNDLE, true)
    expect(enable.hasAttribute('disabled')).toBe(true)
    const lists = list.mock.calls.length
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-in', method: 'subscription' })] }))
    await act(async () => { change.resolve(changed('restart-required')) })
    await vi.waitFor(() => { expect(list.mock.calls.length).toBeGreaterThan(lists) })
    expect(await within(page).findByRole('listitem', { name: 'Claude Code (subscription)' })).toBeTruthy()
  })

  it('says what a switch left to do while the page is still empty', async () => {
    const { slots, list, listBundles, setBundleEnabled } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValue(ok([bundle()]))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    setBundleEnabled.mockResolvedValueOnce(changed('failed'))
    await act(async () => { fireEvent.click(await within(main).findByRole('button', { name: 'Turn on Claude Code (subscription)' })) })
    expect(within(main).getByRole('status').textContent).toBe('Couldn\'t switch Claude Code (subscription). Try again, or switch it from Plugins.')
  })

  it('opens the Plugins list after leaving the page', async () => {
    const { slots, list, listBundles, openList, close } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValue(ok([bundle({ enabled: true })]))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    const open = await within(main).findByRole('button', { name: 'Open Plugins' })
    expect(within(main).queryByRole('button', { name: 'Turn on Claude Code (subscription)' })).toBeNull()
    fireEvent.click(open)
    expect(close).toHaveBeenCalledTimes(1)
    expect(openList).toHaveBeenCalledTimes(1)
  })

  it('offers only the route while the Plugins page cannot be opened', async () => {
    const { slots, list, listBundles } = await bench({ navigation: false })
    list.mockResolvedValue(ok({ accounts: [] }))
    listBundles.mockResolvedValue(ok([bundle()]))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    await within(main).findByRole('button', { name: 'Turn on Claude Code (subscription)' })
    expect(within(main).getAllByRole('button')).toHaveLength(1)
  })

  it('offers no action it cannot take', async () => {
    const { slots, list } = await bench({ manager: false, navigation: false })
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    await within(main).findByText(/No agent CLI is registered yet/u)
    expect(within(main).queryByRole('button')).toBeNull()
  })
})
