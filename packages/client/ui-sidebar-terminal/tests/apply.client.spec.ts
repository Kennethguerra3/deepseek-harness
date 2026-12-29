// @vitest-environment jsdom
/** Terminal views, copy, and tab retention follow the plugin lifetime. */
import { createElement } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import type { ShortcutBinding, ShortcutCommand, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { ShortcutRegistry } from '@deepseek-ai/dsh-client-shortcuts/src/client/registry.ts'
import { createWorkspaceShortcutControls, installWorkspaceShortcuts } from '@deepseek-ai/dsh-client-ui-workspace/src/client/shortcuts.ts'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WebTerminalId, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import type { SidebarRightCloseHandler } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SidebarRightOpenTab } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { apply, inject } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'
import { TerminalGuide, type TerminalGuideInjected } from '../src/client/TerminalGuide.tsx'
import { LazyTerminalBody } from '../src/client/LazyTerminalBody.tsx'
import { TerminalTitle } from '../src/client/TerminalTitle.tsx'
import { AgentTerminalOpener, type AgentTerminalOpenerInjected } from '../src/client/AgentTerminalOpener.tsx'
import type { TerminalInjected } from '../src/client/face.ts'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/locales.ts'

vi.mock('@xterm/xterm', () => ({ Terminal: vi.fn() }))
const SHORTCUT_CATALOG: readonly never[] = []

const renderedTerminal = vi.hoisted(() => vi.fn(() => null))
vi.mock('../src/client/terminal.tsx', () => ({ TerminalBody: renderedTerminal }))

afterEach(() => { cleanup(); renderedTerminal.mockClear() })

async function mountPlugin(options: { sessions?: unknown; platform?: 'macos' | 'windows' | 'linux'; catalog?: ShortcutRegistry['catalog'] } = {}) {
  const ctx = new Context()
  if (options.sessions !== undefined) ctx.provide('sessions', options.sessions as never)
  const tabs = new SidebarRightTabRegistry(ctx)
  ctx.provide('sidebarRightTabs', tabs)
  const entries: {
    name: string
    key?: string
    id?: string
    locale: string
    component: unknown
    inject: (id: SessionId) => unknown
  }[] = []
  const dictionaries = new Map<string, unknown>()
  let closeHandler: SidebarRightCloseHandler | undefined
  const model = { state: {} }
  const represented = new Set<WebTerminalId>()
  const bound = new Map<string, WebTerminalId>()
  const rosterListeners = new Map<SessionId, (terminals: readonly WebTerminalInfo[]) => void>()
  const releaseRoster = vi.fn()
  const terminals = {
    retainTabs: vi.fn(), view: vi.fn(() => model), close: vi.fn(), closeFailures: {}, retryClose: vi.fn(),
    launchShells: vi.fn(async () => ({ shells: [], selectedShell: undefined })), selectShell: vi.fn(),
    recover: vi.fn(async (_sessionId: SessionId): Promise<WebTerminalInfo[]> => []),
    watch: vi.fn((sessionId: SessionId, listener: (terminals: readonly WebTerminalInfo[]) => void) => {
      rosterListeners.set(sessionId, listener)
      return releaseRoster
    }),
    isRepresented: vi.fn((_sessionId: SessionId, id: WebTerminalId) => represented.has(id)),
    bind: vi.fn((_sessionId: SessionId, contentId: string, id: WebTerminalId) => { represented.add(id); bound.set(contentId, id) }),
    boundTerminal: vi.fn((_sessionId: SessionId, contentId: string) => bound.get(contentId)),
  }
  let params: { terminalId: WebTerminalId } | { shellPath: string } | undefined
  const occurrence = vi.fn(() => ({ navigation: { getSnapshot: () => ({ params, address: 'sidebar://terminal/content' }) } }))
  const sidebarTabs: { id: string; kind: string; contentId: string }[] = []
  let adopted = true
  const openTabIn = vi.fn(() => {
    if (adopted) sidebarTabs.push({ id: `tab-${sidebarTabs.length + 1}`, kind: 'terminal', contentId: `sidebar://terminal/${sidebarTabs.length + 1}` })
  })
  const tabsIn = vi.fn(() => [...sidebarTabs])
  const closeIn = vi.fn((_sessionId: SessionId, tabId: string) => { sidebarTabs.splice(sidebarTabs.findIndex(tab => tab.id === tabId), 1) })
  const openTabs = createSnapshotStore<readonly SidebarRightOpenTab[]>([])
  const commandTarget = vi.fn(), openTabFromTarget = vi.fn()
  const commands: ShortcutCommand[] = []
  ctx.provide('webTerminals', terminals as never)
  ctx.provide('sidebarRight', {
    tabDomain: { occurrence }, openTabIn, tabsIn, closeIn, openTabs, commandTarget, openTabFromTarget,
    registerCloseHandler: (kind: string, handler: SidebarRightCloseHandler) => { expect(kind).toBe('terminal'); closeHandler = handler; return () => { closeHandler = undefined } },
  } as never)
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: (options: Omit<typeof entries[number], 'component'>, component: unknown) => { const entry = { ...options, component }; entries.push(entry); return () => { entries.splice(entries.indexOf(entry), 1) } },
  } as never)
  ctx.provide('shortcuts', { register: (command: ShortcutCommand) => {
    commands.push(command)
    return () => { commands.splice(commands.indexOf(command), 1) }
  }, catalog: options.catalog ?? { getSnapshot: () => SHORTCUT_CATALOG, subscribe: () => () => {} }, platform: options.platform ?? 'linux' } as never)
  ctx.provide('locale', {
    bind: () => (key: string) => key,
    register: (name: string, values: unknown) => { dictionaries.set(name, values); return () => { dictionaries.delete(name) } },
  } as never)
  // The plugin injects `theme` because its body reads the `useTheme` standard prop that service publishes.
  ctx.provide('theme', {} as never)
  const fiber = await ctx.plugin({ inject, apply })
  return {
    tabs, entries, dictionaries, terminals, model, occurrence, openTabIn, tabsIn, closeIn, sidebarTabs, openTabs,
    commandTarget, openTabFromTarget, commands, represented, rosterListeners, releaseRoster,
    setAdopted(next: boolean) { adopted = next },
    get closeHandler() { return closeHandler },
    setParams(next: typeof params) { params = next },
    async dispose() { await fiber.dispose(); await ctx.fiber.dispose() },
  }
}

it('registers terminal views and the agent terminal opener without recovery or cleanup slots, then releases contributions on unload', async () => {
  expect(hostApply).not.toThrow()
  const h = await mountPlugin()
  try {
    const definition = h.tabs.get('terminal')!
    expect(definition.title('sidebar://terminal')).toBe('title')
    expect(definition.guide?.map(entry => [entry.order, entry.title(), entry.description?.()])).toEqual([[20, 'new', 'description']])
    const Icon = definition.guide?.[0]?.icon
    if (Icon === undefined) throw new Error('Terminal guide icon was not registered')
    expect(renderToStaticMarkup(createElement(Icon, { size: 22 }))).toContain('width="22"')
    expect(renderToStaticMarkup(createElement(Icon))).toContain('width="36"')
    expect(definition.multiple).toBe(true)
    expect(h.dictionaries.get('sidebarTerminal')).toEqual({ en, zh, ja, es, fr, de, ru, pt })
    expect(h.entries.map(entry => [entry.name, entry.component, entry.locale])).toEqual([
      ['sidebar.right.tab.guide.entry', TerminalGuide, 'sidebarTerminal'],
      ['sidebar.right.pane.tab', LazyTerminalBody, 'sidebarTerminal'],
      ['sidebar.right.pane.tab.title', TerminalTitle, 'sidebarTerminal'],
      ['conversation.session.header.actions', AgentTerminalOpener, 'sidebarTerminal'],
    ])
    const sessionId = 'session' as SessionId
    const launcher = h.entries[0]!.inject(sessionId) as TerminalGuideInjected
    const signal = new AbortController().signal
    await launcher.loadShells(signal)
    expect(h.terminals.launchShells).toHaveBeenCalledWith(sessionId, signal)
    launcher.selectShell('/bin/bash')
    expect(h.terminals.selectShell).toHaveBeenCalledWith('/bin/bash')
    const face = h.entries[1]!.inject(sessionId) as TerminalInjected
    // The body reads the application theme through the global `useTheme` standard prop, not an injected source.
    expect(face).not.toHaveProperty('hooks')
    expect(face.view('tab')).toBe(h.model)
    expect(h.terminals.view).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', undefined, undefined)
    const terminalId = 'retained' as WebTerminalId
    h.setParams({ terminalId })
    h.setParams({ shellPath: '/bin/bash' })
    face.view('tab')
    expect(h.terminals.view).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', undefined, '/bin/bash')
    h.setParams({ terminalId })
    expect(face.keyedHooks.terminal('tab')).toBe(h.model.state)
    expect(h.terminals.view).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', terminalId, undefined)
    expect(h.occurrence).toHaveBeenLastCalledWith(sessionId, { id: 'tab' })
    if (h.closeHandler === undefined) throw new Error('Terminal close handler was not registered')
    h.closeHandler(sessionId, { id: 'tab', contentId: 'sidebar://terminal/content' } as Parameters<SidebarRightCloseHandler>[1])
    expect(h.terminals.close).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', terminalId)
    h.setParams(undefined)
    h.closeHandler(sessionId, { id: 'new-tab', contentId: 'sidebar://terminal/new' } as Parameters<SidebarRightCloseHandler>[1])
    expect(h.terminals.close).toHaveBeenLastCalledWith(sessionId, 'new-tab', 'sidebar://terminal/new', undefined)
    expect(h.terminals.recover).not.toHaveBeenCalled()
    expect(h.terminals.retryClose).not.toHaveBeenCalled()
    expect(h.openTabIn).not.toHaveBeenCalled()
  } finally {
    await h.dispose()
  }
  expect(h.closeHandler).toBeUndefined()
  expect(h.tabs.get('terminal')).toBeUndefined()
  expect(h.entries).toEqual([])
  expect(h.dictionaries.size).toBe(0)
})

it('opens a terminal for the command target and refuses without a selected Session', async () => {
  const h = await mountPlugin()
  try {
    const command = h.commands[0]!
    expect(command.label()).toBe('new')
    const input = { region: 'page', modal: null, target: null } as const
    expect(command.resolve(input)).toEqual({ status: 'blocked', reason: 'shortcut.noSession' })
    const target = { sessionId: 'terminal-session' }
    h.commandTarget.mockReturnValue(target)
    const result = command.resolve(input)
    if (result.status !== 'handled') throw new Error('Expected terminal command to be available')
    result.run()
    expect(h.openTabFromTarget).toHaveBeenCalledWith('terminal', target)
  } finally { await h.dispose() }
  expect(h.commands).toEqual([])
})

it('loads the terminal body implementation when its registered wrapper mounts', async () => {
  render(createElement(LazyTerminalBody, {} as never))
  await waitFor(() => { expect(renderedTerminal).toHaveBeenCalledOnce() })
})

it('retains terminal metadata from dormant layouts and releases its inventory subscription on unload', async () => {
  const h = await mountPlugin()
  const terminal = { sessionId: 'inactive' as SessionId, tabId: 't', kind: 'terminal', contentId: 'terminal' } as SidebarRightOpenTab
  h.openTabs.set([terminal, { ...terminal, kind: 'documentPreview', contentId: 'file' }])
  await expect.poll(() => h.terminals.retainTabs).toHaveBeenLastCalledWith([terminal])
  await h.dispose()
  expect(h.terminals.retainTabs).toHaveBeenLastCalledWith([])
  const calls = h.terminals.retainTabs.mock.calls.length
  h.openTabs.set([terminal])
  await Promise.resolve()
  expect(h.terminals.retainTabs).toHaveBeenCalledTimes(calls)
})

it('opens each running agent terminal once, binds its new tab and skips other terminals', async () => {
  const h = await mountPlugin()
  try {
    const sessionId = 'session' as SessionId
    const entry = h.entries.find(item => item.name === 'conversation.session.header.actions')!
    expect(entry.id).toBe('agent-terminals')
    const opener = entry.inject(sessionId) as AgentTerminalOpenerInjected
    expect(entry.inject(sessionId)).toBe(opener)
    const release = opener.watchAgentTerminals()
    expect(release).toBe(h.releaseRoster)
    const listener = h.rosterListeners.get(sessionId)!
    const base: WebTerminalInfo = {
      id: 'user' as WebTerminalId, title: 'zsh', shell: { path: '/bin/zsh', name: 'zsh', args: ['-i'] }, cwd: '/workspace',
      cols: 80, rows: 24, state: 'running', exitCode: null, origin: 'user', control: 'user',
    }
    const agent: WebTerminalInfo = { ...base, id: 'agent' as WebTerminalId, origin: 'agent', control: 'agent', sandboxMode: 'workspace-write' }
    const exited: WebTerminalInfo = { ...agent, id: 'exited' as WebTerminalId, state: 'exited', exitCode: 0 }
    h.represented.add('shown' as WebTerminalId)
    listener([base, exited, { ...agent, id: 'shown' as WebTerminalId }, agent])
    expect(h.openTabIn).toHaveBeenCalledExactlyOnceWith(sessionId, 'terminal', { params: { terminalId: 'agent' } })
    expect(h.terminals.bind).toHaveBeenCalledExactlyOnceWith(sessionId, 'sidebar://terminal/1', 'agent')
    listener([agent])
    expect(h.openTabIn).toHaveBeenCalledOnce()
    h.setAdopted(false)
    const pending: WebTerminalInfo = { ...agent, id: 'pending' as WebTerminalId }
    listener([pending])
    expect(h.openTabIn).toHaveBeenCalledTimes(2)
    expect(h.terminals.bind).toHaveBeenCalledOnce()
    const props = { watchAgentTerminals: opener.watchAgentTerminals } as Parameters<typeof AgentTerminalOpener>[0]
    const view = render(createElement(AgentTerminalOpener, props))
    expect(view.container.innerHTML).toBe('')
    view.unmount()
    await waitFor(() => { expect(h.releaseRoster).toHaveBeenCalledOnce() })
  } finally {
    await h.dispose()
  }
})

it('closes the tabs of a terminal that leaves the roster in Agent control and keeps taken-over and user tabs', async () => {
  const h = await mountPlugin()
  try {
    const sessionId = 'session' as SessionId
    const entry = h.entries.find(item => item.name === 'conversation.session.header.actions')!
    ;(entry.inject(sessionId) as AgentTerminalOpenerInjected).watchAgentTerminals()
    const listener = h.rosterListeners.get(sessionId)!
    const agent: WebTerminalInfo = {
      id: 'agent' as WebTerminalId, title: 'dev server', shell: { path: '/bin/zsh', name: 'zsh', args: ['-i'] }, cwd: '/workspace',
      cols: 80, rows: 24, state: 'running', exitCode: null, origin: 'agent', control: 'agent', sandboxMode: 'workspace-write',
    }
    const takenOver: WebTerminalInfo = { ...agent, id: 'taken-over' as WebTerminalId }
    listener([agent, takenOver])
    expect(h.sidebarTabs.map(tab => h.terminals.boundTerminal(sessionId, tab.contentId))).toEqual(['agent', 'taken-over'])
    h.sidebarTabs.push({ id: 'guide', kind: 'guide', contentId: 'sidebar://guide' })
    listener([agent, { ...takenOver, control: 'user' }])
    expect(h.closeIn).not.toHaveBeenCalled()
    listener([])
    expect(h.closeIn).toHaveBeenCalledExactlyOnceWith(sessionId, 'tab-1')
    expect(h.sidebarTabs.map(tab => tab.id)).toEqual(['tab-2', 'guide'])
    listener([])
    expect(h.closeIn).toHaveBeenCalledOnce()
  } finally {
    await h.dispose()
  }
})

it('opens the find bar of the terminal page the sidebar command names, anywhere in the window', async () => {
  const h = await mountPlugin()
  try {
    const command = h.commands.find(item => item.id === 'terminal.find')!
    expect(command.label()).toBe('search.title')
    expect(command.regions).toEqual(['page', 'editable', 'terminal'])
    expect(command.modals).toEqual([])
    const sessionId = 'session' as SessionId
    const face = h.entries.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject(sessionId) as TerminalInjected
    const open = vi.fn()
    const withdraw = face.registerFind('tab-1', open)
    const field = document.createElement('input')
    const page = { region: 'editable', modal: null, target: field } as const
    h.commandTarget.mockReturnValue({ sessionId, tabId: 'tab-1' })
    const result = command.resolve(page)
    expect(h.commandTarget).toHaveBeenCalledWith(field)
    if (result.status !== 'handled') throw new Error('Expected the find command to reach the terminal page')
    expect(open).not.toHaveBeenCalled()
    result.run()
    expect(open).toHaveBeenCalledOnce()
    // Another page, another Session's page of the same key, or no page holds no find bar.
    const noTerminal = { status: 'blocked', reason: 'shortcut.noTerminal' }
    h.commandTarget.mockReturnValue({ sessionId, tabId: 'tab-2' })
    expect(command.resolve(page)).toEqual(noTerminal)
    h.commandTarget.mockReturnValue({ sessionId: 'other' as SessionId, tabId: 'tab-1' })
    expect(command.resolve(page)).toEqual(noTerminal)
    h.commandTarget.mockReturnValue({ sessionId, tabId: undefined })
    expect(command.resolve(page)).toEqual(noTerminal)
    h.commandTarget.mockReturnValue(undefined)
    expect(command.resolve({ ...page, region: 'page', target: null })).toEqual(noTerminal)
    // Windows and macOS Desktop deliver the key under a dialog too; the find field must not take focus from it.
    h.commandTarget.mockClear()
    expect(command.resolve({ ...page, modal: 'settings' })).toEqual({ status: 'blocked', reason: 'shortcut.closeDialog' })
    expect(h.commandTarget).not.toHaveBeenCalled()
    // A page withdrawn after a newer offer for the same key leaves that offer in place.
    h.commandTarget.mockReturnValue({ sessionId, tabId: 'tab-1' })
    const newer = vi.fn()
    const withdrawNewer = face.registerFind('tab-1', newer)
    withdraw()
    const again = command.resolve(page)
    if (again.status !== 'handled') throw new Error('Expected the newer find bar')
    again.run()
    expect(newer).toHaveBeenCalledOnce()
    withdrawNewer()
    expect(command.resolve(page)).toEqual(noTerminal)
  } finally { await h.dispose() }
  expect(h.commands).toEqual([])
})

it('steps between the command blocks of the terminal page the sidebar command names', async () => {
  const h = await mountPlugin()
  try {
    const previous = h.commands.find(item => item.id === 'terminal.previousBlock')!
    const next = h.commands.find(item => item.id === 'terminal.nextBlock')!
    expect([previous.label(), next.label()]).toEqual(['block.previous', 'block.next'])
    expect([previous.regions, next.regions]).toEqual([['terminal'], ['terminal']])
    expect([previous.modals, next.modals]).toEqual([[], []])
    const sessionId = 'session' as SessionId
    const face = h.entries.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject(sessionId) as TerminalInjected
    const step = vi.fn((_direction: 'previous' | 'next') => true)
    const withdraw = face.registerBlocks('tab-1', step)
    const input = { region: 'terminal', modal: null, target: document.createElement('textarea') } as const
    h.commandTarget.mockReturnValue({ sessionId, tabId: 'tab-1' })
    for (const [command, direction] of [[previous, 'previous'], [next, 'next']] as const) {
      const result = command.resolve(input)
      if (result.status !== 'handled') throw new Error('Expected the block command to reach the terminal page')
      expect(step).not.toHaveBeenCalledWith(direction)
      result.run()
      expect(step).toHaveBeenLastCalledWith(direction)
    }
    expect(h.commandTarget).toHaveBeenCalledWith(input.target)
    const noTerminal = { status: 'blocked', reason: 'shortcut.noTerminal' }
    h.commandTarget.mockReturnValue({ sessionId, tabId: 'tab-2' })
    expect(previous.resolve(input)).toEqual(noTerminal)
    h.commandTarget.mockReturnValue({ sessionId, tabId: undefined })
    expect(previous.resolve(input)).toEqual(noTerminal)
    h.commandTarget.mockReturnValue(undefined)
    expect(next.resolve(input)).toEqual(noTerminal)
    // Windows and macOS Desktop deliver the key under a dialog too, where the scrolled screen would stay hidden.
    expect(next.resolve({ ...input, modal: 'settings' })).toEqual({ status: 'blocked', reason: 'shortcut.closeDialog' })
    // A page withdrawn after a newer offer for the same key leaves that offer in place.
    h.commandTarget.mockReturnValue({ sessionId, tabId: 'tab-1' })
    const newer = vi.fn((_direction: 'previous' | 'next') => false)
    const withdrawNewer = face.registerBlocks('tab-1', newer)
    withdraw()
    const again = previous.resolve(input)
    if (again.status !== 'handled') throw new Error('Expected the newer block step')
    again.run()
    expect(newer).toHaveBeenCalledExactlyOnceWith('previous')
    withdrawNewer()
    expect(previous.resolve(input)).toEqual(noTerminal)
  } finally { await h.dispose() }
  expect(h.commands).toEqual([])
})

/** Register the workspace's own commands, session fork among them, into a registry as the workspace plugin does. */
async function installWorkspaceCommands(registry: ShortcutRegistry): Promise<() => Promise<void>> {
  const ctx = new Context()
  ctx.provide('locale', { bind: () => (key: string) => key } as never)
  ctx.provide('shortcuts', { register: (command: ShortcutCommand) => registry.register(command) } as never)
  const fiber = await ctx.plugin({
    inject: ['locale', 'shortcuts'],
    apply: (scope: Context) => {
      installWorkspaceShortcuts(scope, { startSession: vi.fn(), forkSession: vi.fn() }, createWorkspaceShortcutControls(),
        vi.fn(), vi.fn(), vi.fn())
    },
  })
  return async () => { await fiber.dispose(); await ctx.fiber.dispose() }
}

it.each([
  ['desktop', 'macos'], ['desktop', 'windows'], ['desktop', 'linux'], ['web', 'macos'], ['web', 'windows'], ['web', 'linux'],
] as const)('gives the find shortcut a default that no other F binding holds on %s %s', async (runtime, platform) => {
  const h = await mountPlugin()
  const registry = new ShortcutRegistry(runtime, platform)
  const uninstall = await installWorkspaceCommands(registry)
  try {
    expect(registry.catalog.getSnapshot().some(entry => entry.id === 'session.fork')).toBe(true)
    // The code viewer's fixed Primary+F is a private constant of that package.
    registry.registerFixed({
      id: 'codeViewer.find' as ShortcutCommandId, label: () => 'find', keys: [], group: 'application',
      bindings: [{ code: 'KeyF', modifiers: ['primary'] }],
    })
    for (const command of h.commands) registry.register(command)
    const row = registry.catalog.getSnapshot().find(entry => entry.id === 'terminal.find')!
    expect(row.issue).toBeNull()
    expect(row.conflicts).toEqual([])
    expect(row.binding === null).toBe(runtime === 'web' && platform === 'linux')
  } finally {
    await uninstall()
    await h.dispose()
  }
})

it.each([
  ['desktop', 'macos'], ['desktop', 'windows'], ['desktop', 'linux'], ['web', 'macos'], ['web', 'windows'], ['web', 'linux'],
] as const)('gives the block shortcuts defaults that no other binding holds on %s %s, and none on Linux', async (runtime, platform) => {
  const h = await mountPlugin()
  const registry = new ShortcutRegistry(runtime, platform)
  const uninstall = await installWorkspaceCommands(registry)
  try {
    for (const command of h.commands) registry.register(command)
    const rows = registry.catalog.getSnapshot().filter(entry => entry.id === 'terminal.previousBlock' || entry.id === 'terminal.nextBlock')
    expect(rows.map(row => [row.issue, row.conflicts, row.binding === null])).toEqual([
      [null, [], platform === 'linux'], [null, [], platform === 'linux'],
    ])
  } finally {
    await uninstall()
    await h.dispose()
  }
})

it('recognizes the current keys of the block shortcuts: default, reassigned, cleared and in conflict', async () => {
  const registry = new ShortcutRegistry('web', 'windows')
  const h = await mountPlugin({ platform: 'windows', catalog: registry.catalog })
  try {
    for (const command of h.commands) registry.register(command)
    const face = h.entries.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject('session' as SessionId) as TerminalInjected
    const press = (code: string, keys: KeyboardEventInit = {}): boolean => face.isBlockKey(new KeyboardEvent('keydown', { code, ...keys }))
    const primaryShift = { ctrlKey: true, shiftKey: true }
    expect([press('ArrowUp', primaryShift), press('ArrowDown', primaryShift)]).toEqual([true, true])
    expect([press('ArrowUp'), press('ArrowUp', { ctrlKey: true }), press('ArrowUp', { ...primaryShift, altKey: true }), press('ArrowLeft', primaryShift)])
      .toEqual([false, false, false, false])
    // Another command's key, such as the find bar's, stays with the emulator.
    expect(press('KeyF', { ctrlKey: true, altKey: true })).toBe(false)
    const configure = (revision: string, overrides: Record<string, ShortcutBinding | null>): void => {
      registry.configure({ ...registry.config.getSnapshot(), revision: revision as never, document: { schemaVersion: 1, profiles: { 'web:windows': overrides } } })
    }
    configure('reassigned', { 'terminal.previousBlock': { code: 'KeyP', modifiers: ['control', 'alt', 'shift'] } })
    expect([press('KeyP', { ...primaryShift, altKey: true }), press('ArrowUp', primaryShift), press('ArrowDown', primaryShift)]).toEqual([true, false, true])
    configure('cleared', { 'terminal.previousBlock': null, 'terminal.nextBlock': null })
    expect([press('ArrowUp', primaryShift), press('ArrowDown', primaryShift)]).toEqual([false, false])
    const shared = { code: 'KeyP', modifiers: ['control', 'alt', 'shift'] } as const
    configure('conflict', { 'terminal.previousBlock': shared, 'terminal.nextBlock': shared })
    expect(press('KeyP', { ...primaryShift, altKey: true })).toBe(false)
  } finally { await h.dispose() }
})

it('follows links with the primary modifier of the shortcut registry platform', async () => {
  for (const [platform, commandKey] of [['macos', true], ['windows', false], ['linux', false]] as const) {
    const h = await mountPlugin({ platform })
    try {
      const face = h.entries.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject('session' as SessionId) as TerminalInjected
      expect(face.commandKey).toBe(commandKey)
    } finally { await h.dispose() }
  }
})

it('tells the terminal whether a side browser is installed and addresses files on the Session execution host', async () => {
  const sessionId = 'session' as SessionId
  let host: unknown = null
  const faceOf = vi.fn(() => ({ getSnapshot: () => host }))
  const sessions = { binding: vi.fn((id: SessionId) => id === sessionId ? { session: { projections: { faceOf } } } : undefined) }
  const h = await mountPlugin({ sessions })
  try {
    const face = h.entries.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject(sessionId) as TerminalInjected
    expect(face.sidebarBrowser()).toBe(false)
    const release = h.tabs.register({ id: 'browser-test', kind: 'browser', title: () => 'Browser' })
    expect(face.sidebarBrowser()).toBe(true)
    release()
    expect(face.fileAddress('src/app.ts', '/workspace')).toBe(fileAddressFor(sessionId, '/workspace', 'src/app.ts'))
    expect(faceOf).toHaveBeenCalledWith('workingDirectoryHost')
    host = { id: 'ssh-1', cwd: '/srv/app' }
    expect(face.fileAddress('/etc/hosts', undefined)).toBe(fileAddressFor(sessionId, undefined, '/etc/hosts', 'ssh-1'))
    // A snapshot that names no host id reads as the Host itself.
    for (const local of [undefined, 'ssh-1', { cwd: '/srv/app' }, { id: 7, cwd: '/srv/app' }]) {
      host = local
      expect(face.fileAddress('a/b.ts', '/w')).toBe(fileAddressFor(sessionId, '/w', 'a/b.ts'))
    }
    // A Session not open in this window has no known execution host, so its paths address nothing.
    const other = h.entries.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject('other' as SessionId) as TerminalInjected
    expect(other.fileAddress('a/b.ts', '/w')).toBeUndefined()
  } finally { await h.dispose() }
})

it('addresses no file when no Session service is present', async () => {
  const h = await mountPlugin()
  try {
    const face = h.entries.find(entry => entry.name === 'sidebar.right.pane.tab')!.inject('session' as SessionId) as TerminalInjected
    expect(face.fileAddress('a/b.ts', '/w')).toBeUndefined()
  } finally { await h.dispose() }
})
