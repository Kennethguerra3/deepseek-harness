/** Register interactive terminal tabs and explicit process cleanup with the sidebar. */
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { Context } from '@deepseek-ai/cordis'
import type { WebTerminalId, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { SidebarRightNavigationParams, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-terminal-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { PluginArtworkTerminal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TerminalGuide, type TerminalGuideInjected } from './TerminalGuide.tsx'
import { LazyTerminalBody } from './LazyTerminalBody.tsx'
import { TerminalTitle } from './TerminalTitle.tsx'
import { AgentTerminalOpener, type AgentTerminalOpenerInjected } from './AgentTerminalOpener.tsx'
// import { TerminalRecovery, type TerminalRecoveryInjected } from './TerminalRecovery.tsx'
// import { TerminalCleanup, type TerminalCleanupInjected } from './TerminalCleanup.tsx'
import type { TerminalInjected } from './face.ts'
import type { TerminalBlockDirection } from './terminal-blocks.ts'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

/** Services needed by the terminal's two sidebar seats. */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'webTerminals', 'theme', 'shortcuts']

/**
 * The id of the execution host a Session selected, read from the opaque `workingDirectoryHost` projection snapshot,
 * which holds `{ id, cwd }` for a selected host and nothing for the Host itself.
 */
function executionHostId(snapshot: unknown): string | undefined {
  return typeof snapshot === 'object' && snapshot !== null && 'id' in snapshot && typeof snapshot.id === 'string'
    ? snapshot.id : undefined
}

/**
 * Register the terminal type, observable views and background process cleanup.
 * @param ctx - Client root Context with sidebar and terminal services.
 */
export function apply(ctx: Context): void {
  // let disposed = false
  // const recovered = new Map<SessionId, Promise<void>>()
  // ctx.effect(() => () => { disposed = true; recovered.clear() }, 'ui-sidebar-terminal.lifetime')
  ctx.effect(() => {
    const sync = (): void => { ctx.webTerminals.retainTabs(ctx.sidebarRight.openTabs.getSnapshot().filter(tab => tab.kind === 'terminal')) }
    const unsubscribe = ctx.sidebarRight.openTabs.subscribe(sync)
    sync()
    return () => { unsubscribe(); ctx.webTerminals.retainTabs([]) }
  }, 'ui-sidebar-terminal.window-holds')
  // The navigation parameters of any page or resource type; the callers keep the terminal's own by their keys.
  const target = (sessionId: SessionId, key: string): SidebarRightNavigationParams =>
    ctx.sidebarRight.tabDomain.occurrence(sessionId, { id: key as TabId }).navigation.getSnapshot().params
  const terminalId = (sessionId: SessionId, key: string): WebTerminalId | undefined => {
    const params = target(sessionId, key)
    return params !== undefined && 'terminalId' in params ? params.terminalId : undefined
  }
  const view = (sessionId: SessionId, key: string) => {
    const params = target(sessionId, key)
    const contentId = ctx.sidebarRight.tabDomain.occurrence(sessionId, { id: key as TabId }).navigation.getSnapshot().address
    return ctx.webTerminals.view(sessionId, key, contentId, terminalId(sessionId, key),
      params !== undefined && 'shellPath' in params ? params.shellPath : undefined)
  }
  const namespace = 'sidebarTerminal'
  const id = '@deepseek-ai/dsh-client-ui-sidebar-terminal'
  const t = ctx.locale.bind(namespace)
  ctx.effect(() => ctx.shortcuts.register({
    id: 'terminal.new' as ShortcutCommandId, label: () => t('new'), aliases: ['new terminal', 'shell'],
    defaults: {
      'desktop:macos': { code: 'Backquote', modifiers: ['control'] },
      'desktop:windows': { code: 'Backquote', modifiers: ['control'] },
      'desktop:linux': { code: 'Backquote', modifiers: ['control'] },
      'web:macos': { code: 'Backquote', modifiers: ['control'] },
      'web:windows': { code: 'Backquote', modifiers: ['control'] },
    },
    regions: ['page', 'editable', 'terminal'], modals: [],
    resolve: ({ target: element }) => {
      const target = ctx.sidebarRight.commandTarget(element)
      if (target === undefined) return { status: 'blocked', reason: t('shortcut.noSession') }
      return { status: 'handled', run: () => { ctx.sidebarRight.openTabFromTarget('terminal', target) } }
    },
  }), 'ui-sidebar-terminal: shortcut')
  // The find bar of each terminal page on screen, by Session and occurrence key.
  const finders = new Map<string, () => void>()
  const finderKey = (sessionId: SessionId, key: string): string => `${sessionId}\n${key}`
  // Primary+F belongs to the code viewer's fixed find and, on Windows and Linux, sends Control-F (forward character)
  // to the shell; a single-modifier F is also not a Web default. Desktop adds Shift, as editors do for find in files;
  // the Web uses Alt because session fork already takes Primary+Shift+F there.
  // Windows and macOS Desktop take every bound key before the page sees it, whatever has focus, so a key passed on
  // would do nothing. The command therefore works anywhere: it opens the find bar of the terminal page the sidebar
  // command target names (the focused page, or the active page of the on-screen dock), and is blocked without one.
  ctx.effect(() => ctx.shortcuts.register({
    id: 'terminal.find' as ShortcutCommandId, label: () => t('search.title'), aliases: ['find in terminal', 'search terminal'],
    defaults: {
      'desktop:macos': { code: 'KeyF', modifiers: ['primary', 'shift'] },
      'desktop:windows': { code: 'KeyF', modifiers: ['primary', 'shift'] },
      'desktop:linux': { code: 'KeyF', modifiers: ['primary', 'shift'] },
      'web:macos': { code: 'KeyF', modifiers: ['primary', 'alt'] },
      'web:windows': { code: 'KeyF', modifiers: ['primary', 'alt'] },
    },
    regions: ['page', 'editable', 'terminal'], modals: [],
    resolve: ({ target: element, modal }) => {
      // Desktop priority keys reach the command under a dialog; the find field would take focus from it.
      if (modal !== null) return { status: 'blocked', reason: t('shortcut.closeDialog') }
      const target = ctx.sidebarRight.commandTarget(element)
      const open = target?.tabId === undefined ? undefined : finders.get(finderKey(target.sessionId, target.tabId))
      return open === undefined ? { status: 'blocked', reason: t('shortcut.noTerminal') } : { status: 'handled', run: open }
    },
  }), 'ui-sidebar-terminal: find shortcut')
  // The step between command blocks of each terminal page on screen, keyed as the find bars are.
  const steppers = new Map<string, (direction: TerminalBlockDirection) => boolean>()
  // Arrow keys with one modifier are reserved on Linux, so that platform has no default. Windows and macOS Desktop take
  // the key wherever focus is, so the command steps the terminal page the sidebar command target names, as find does;
  // the Web reads it only from the terminal, where Primary+Shift+Arrow does not select editor text.
  const blockCommands = [
    { direction: 'previous', code: 'ArrowUp', label: 'block.previous' },
    { direction: 'next', code: 'ArrowDown', label: 'block.next' },
  ] as const
  const blockCommandId = (direction: TerminalBlockDirection): ShortcutCommandId => `terminal.${direction}Block` as ShortcutCommandId
  const blockCommandIds = new Set(blockCommands.map(({ direction }) => blockCommandId(direction)))
  const isBlockKey = (event: KeyboardEvent): boolean => {
    const held = { control: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey }
    const modifiers = (['control', 'alt', 'shift', 'meta'] as const).filter(name => held[name])
    // The catalog publishes ARIA keys only for a binding that dispatches: neither unbound nor in conflict.
    return ctx.shortcuts.catalog.getSnapshot().some(({ id: command, binding, aria }) => blockCommandIds.has(command)
      && aria !== undefined && binding?.code === event.code && binding.modifiers.join() === modifiers.join())
  }
  for (const { direction, code, label } of blockCommands) {
    ctx.effect(() => ctx.shortcuts.register({
      id: blockCommandId(direction), label: () => t(label),
      aliases: [`${direction} command`, `${direction} prompt`],
      defaults: {
        'desktop:macos': { code, modifiers: ['primary', 'alt'] },
        'desktop:windows': { code, modifiers: ['primary', 'alt'] },
        'web:macos': { code, modifiers: ['primary', 'shift'] },
        'web:windows': { code, modifiers: ['primary', 'shift'] },
      },
      regions: ['terminal'], modals: [],
      resolve: ({ target: element, modal }) => {
        if (modal !== null) return { status: 'blocked', reason: t('shortcut.closeDialog') }
        const target = ctx.sidebarRight.commandTarget(element)
        const step = target?.tabId === undefined ? undefined : steppers.get(finderKey(target.sessionId, target.tabId))
        if (step === undefined) return { status: 'blocked', reason: t('shortcut.noTerminal') }
        return { status: 'handled', run: () => { step(direction) } }
      },
    }), `ui-sidebar-terminal: ${direction} block shortcut`)
  }
  ctx.effect(() => ctx.locale.register(namespace, { zh, en, ja, es, fr, de, ru, pt }), 'ui-sidebar-terminal.copy')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id, kind: 'terminal', multiple: true, priority: 'builtin', title: () => t('title'),
    guide: [{ id: 'new', order: 20, title: () => t('new'), description: () => t('description'), icon: PluginArtworkTerminal }],
  }), 'ui-sidebar-terminal.type')
  ctx.effect(() => ctx.sidebarRight.registerCloseHandler('terminal', (sessionId, tab) => {
    ctx.webTerminals.close(sessionId, tab.id, tab.contentId, terminalId(sessionId, tab.id))
  }), 'ui-sidebar-terminal.close')
  const inject = (sessionId: SessionId): TerminalInjected => ({
    view: key => view(sessionId, key),
    keyedHooks: { terminal: key => view(sessionId, key).state },
    sidebarBrowser: () => ctx.sidebarRightTabs.get('browser') !== undefined,
    // Terminals run where the Session executes, so a path names a file on its execution host, read at click time.
    fileAddress: (path, directory) => {
      const session = ctx.get('sessions')?.binding(sessionId)?.session
      if (session === undefined) return undefined
      const host = session.projections.faceOf('workingDirectoryHost').getSnapshot()
      return fileAddressFor(sessionId, directory, path, executionHostId(host))
    },
    commandKey: ctx.shortcuts.platform === 'macos',
    registerFind: (key, open) => {
      const entry = finderKey(sessionId, key)
      finders.set(entry, open)
      return () => { if (finders.get(entry) === open) finders.delete(entry) }
    },
    registerBlocks: (key, step) => {
      const entry = finderKey(sessionId, key)
      steppers.set(entry, step)
      return () => { if (steppers.get(entry) === step) steppers.delete(entry) }
    },
    isBlockKey,
  })
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.entry', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide.entry', key: id, locale: namespace,
    inject: (sessionId): TerminalGuideInjected => ({
      hooks: { shortcuts: ctx.shortcuts.catalog },
      loadShells: signal => ctx.webTerminals.launchShells(sessionId, signal),
      selectShell: (path) => { ctx.webTerminals.selectShell(path) },
    }),
  }, TerminalGuide)), 'ui-sidebar-terminal.guide')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab', key: id, locale: namespace,
      inject,
    }, LazyTerminalBody,
  )), 'ui-sidebar-terminal.body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: id, locale: namespace, inject }, TerminalTitle,
  )), 'ui-sidebar-terminal.title')
  const openAgentTerminals = (sessionId: SessionId, terminals: readonly WebTerminalInfo[]): void => {
    for (const info of terminals) {
      if (info.origin !== 'agent' || info.state !== 'running' || ctx.webTerminals.isRepresented(sessionId, info.id)) continue
      const before = new Set(ctx.sidebarRight.tabsIn(sessionId).map(tab => tab.id))
      ctx.sidebarRight.openTabIn(sessionId, 'terminal', { params: { terminalId: info.id } })
      // Binding before the body mounts keeps the tab attached to this terminal across reload.
      const opened = ctx.sidebarRight.tabsIn(sessionId).find(tab => tab.kind === 'terminal' && !before.has(tab.id))
      if (opened !== undefined) ctx.webTerminals.bind(sessionId, opened.contentId, info.id)
    }
  }
  // Terminals each Session's latest roster listed under Agent control. One that leaves the roster while the Agent
  // controls it was ended by the Agent or its Session, so this window closes the tabs bound to it.
  const agentControlled = new Map<SessionId, ReadonlySet<WebTerminalId>>()
  const closeEndedAgentTerminals = (sessionId: SessionId, terminals: readonly WebTerminalInfo[]): void => {
    const listed = new Set(terminals.map(info => info.id))
    const ended = new Set([...agentControlled.get(sessionId) ?? []].filter(terminal => !listed.has(terminal)))
    const controlled = terminals.filter(info => info.origin === 'agent' && info.control === 'agent')
    agentControlled.set(sessionId, new Set(controlled.map(info => info.id)))
    if (ended.size === 0) return
    for (const tab of ctx.sidebarRight.tabsIn(sessionId)) {
      const bound = tab.kind === 'terminal' ? ctx.webTerminals.boundTerminal(sessionId, tab.contentId) : undefined
      if (bound !== undefined && ended.has(bound)) ctx.sidebarRight.closeIn(sessionId, tab.id)
    }
  }
  const watches = new Map<SessionId, AgentTerminalOpenerInjected>()
  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'agent-terminals', locale: namespace,
    inject: (sessionId): AgentTerminalOpenerInjected => {
      let watch = watches.get(sessionId)
      if (watch === undefined) {
        watch = {
          watchAgentTerminals: () => ctx.webTerminals.watch(sessionId, (terminals) => {
            closeEndedAgentTerminals(sessionId, terminals)
            openAgentTerminals(sessionId, terminals)
          }),
        }
        watches.set(sessionId, watch)
      }
      return watch
    },
  }, AgentTerminalOpener)), 'ui-sidebar-terminal.agent-terminals')
  // ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
  //   name: 'conversation.session.header.actions', id, locale: namespace,
  //   inject: (sessionId): TerminalRecoveryInjected => ({
  //     restore: () => {
  //       let pending = recovered.get(sessionId)
  //       if (pending === undefined) {
  //         for (const tab of ctx.sidebarRight.tabsIn(sessionId)) {
  //           if (tab.kind === 'terminal') view(sessionId, tab.id)
  //         }
  //         pending = ctx.webTerminals.recover(sessionId).then((terminals) => {
  //           if (disposed) return
  //           for (const info of terminals) ctx.sidebarRight.openTabIn(sessionId, 'terminal', {
  //             params: { terminalId: info.id },
  //           })
  //         }).catch((error: unknown) => { recovered.delete(sessionId); throw error })
  //         recovered.set(sessionId, pending)
  //       }
  //       return pending
  //     },
  //   }),
  // }, TerminalRecovery)), 'ui-sidebar-terminal.recovery')
  // ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
  //   name: 'shell.overlay', id, locale: namespace,
  //   inject: (): TerminalCleanupInjected => ({
  //     hooks: { closeFailures: ctx.webTerminals.closeFailures },
  //     retryClose: (terminalId) => { ctx.webTerminals.retryClose(terminalId) },
  //   }),
  // }, TerminalCleanup)), 'ui-sidebar-terminal.cleanup')
}
