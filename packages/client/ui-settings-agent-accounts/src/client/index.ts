/**
 * The agent CLI accounts settings page, browser half: one read-only card per CLI that a subagent provider or a model
 * route registered with the Host's `agentAccounts` Remote, with its sign-in state, method, and the terminal command that
 * signs it in. The page appears while the Host serves that Remote and the current Peer may list it; the owner always
 * may. The same plugin puts the Claude Code model route's card on the Models page: the switch that runs the route,
 * through the Host plugin manager, and the sign-in of the CLI it uses.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the settings shell's SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: the Models page's SlotMap merge (the 'settings.models.account-routes' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
// Type-only: the ctx.pluginNavigation Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the ctx.remote Context merge and the connection reset event.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: the forwarded `plugin-manager/changed` event's declaration.
import type {} from '@deepseek-ai/dsh-plugin-manager/types'
// Type-only: the ctx.remoteAccess Context merge.
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { AgentAccountsController } from './agent-accounts-controller.ts'
import { AgentAccountsSection, type AgentAccountsSectionInjected } from './AgentAccountsSection.tsx'
import { ClaudeCodeRouteCard, type ClaudeCodeRouteCardInjected } from './ClaudeCodeRouteCard.tsx'
import { CLAUDE_CODE_ROUTE_ID, ClaudeCodeRouteController } from './claude-code-route-controller.ts'
import { en, zh, ja, es, fr, de, ru, pt, type AgentAccountsLocaleKey } from './locales.ts'

export type { AgentAccountsSectionInjected, AgentAccountsSectionProps } from './AgentAccountsSection.tsx'
export type { AgentAccountsState } from './agent-accounts-controller.ts'
export type { ClaudeCodeRouteCardInjected, ClaudeCodeRouteCardProps } from './ClaudeCodeRouteCard.tsx'
export type { ClaudeCodeRouteState, RouteBundle, RouteSwitchOutcome } from './claude-code-route-controller.ts'
export type { AgentAccountsLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Agent CLI accounts settings page and Claude Code route card copy. */
    'settings.agentAccounts': AgentAccountsLocaleKey
  }
}

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess']

/**
 * Register the page's copy; the page itself while the Host serves `agentAccounts` and the Peer may list it; and the
 * Claude Code route's card on the Models page while the Peer may also switch the profile's bundles.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('settings.agentAccounts', { en, zh, ja, es, fr, de, ru, pt }),
    'ui-settings-agent-accounts: dictionaries')
  const t = ctx.locale.bind('settings.agentAccounts')
  const pluginsReachable = createSnapshotStore(false)
  ctx.inject(['pluginNavigation'], (scope) => {
    scope.effect(() => {
      pluginsReachable.set(true)
      return () => { pluginsReachable.set(false) }
    }, 'ui-settings-agent-accounts: Plugins page reachable')
  })
  ctx.inject(['remote:agentAccounts'], (scope) => {
    const controller = new AgentAccountsController(scope.remote.agentAccounts)
    const route = new ClaudeCodeRouteController()
    scope.effect(() => () => {
      controller.dispose()
      route.dispose()
    }, 'ui-settings-agent-accounts: answers')
    scope.effect(() => {
      const disposers = [
        scope.on('connection/reset', () => {
          void controller.reconnect()
          route.changed()
        }),
        // A plugin that loads or unloads registers or withdraws its CLI, and may be the route's own bundle.
        scope.remote.$on('plugin-manager/changed', () => {
          controller.changed()
          route.changed()
        }),
        scope.remote.$on('llm/adapters-updated', () => { controller.changed() }),
      ]
      return () => { for (const dispose of disposers) dispose() }
    }, 'ui-settings-agent-accounts: Host invalidations')
    const enableRoute = (enabled: boolean): void => {
      void route.setEnabled(enabled).then(() => { controller.changed() })
    }
    const injected = (): AgentAccountsSectionInjected => ({
      hooks: { agentAccounts: controller.store, claudeCodeRoute: route.store, pluginsReachable },
      load: () => controller.load(),
      refresh: id => controller.refresh(id),
      ensureRoute: () => { route.ensure() },
      enableRoute: () => { enableRoute(true) },
      openPlugins: () => { ctx.get('pluginNavigation')?.openList() },
    })
    const card: ClaudeCodeRouteCardInjected = {
      hooks: { claudeCodeRoute: route.store, agentAccounts: controller.store },
      ensure: () => {
        route.ensure()
        void controller.load()
      },
      retry: () => { void route.load() },
      setEnabled: enableRoute,
      check: () => {
        const listed = controller.store.getSnapshot().accounts.some(entry => entry.id === CLAUDE_CODE_ROUTE_ID)
        void (listed ? controller.refresh(CLAUDE_CODE_ROUTE_ID) : controller.reload())
      },
    }
    scope.remoteAccess.whenAccess('agentAccounts/list', () => scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section',
      id: 'agent-accounts',
      // After Remote connection (25): the pages that configure dsh come before one that only reports on outside CLIs.
      order: 30,
      label: () => t('nav'),
      locale: 'settings.agentAccounts',
      inject: injected,
    }, AgentAccountsSection)))
    scope.inject(['remote:pluginManager'], (manager) => {
      // The switch is the owner's: the plugin manager answers no other Peer.
      manager.remoteAccess.whenAccess('pluginManager/setBundleEnabled', function* () {
        yield route.attach(manager.remote.pluginManager)
        yield manager.remoteAccess.whenAccess('agentAccounts/list', () => manager.slots.inject(
          'settings.models.account-routes',
          () => manager.slots.register({
            name: 'settings.models.account-routes',
            id: 'claude-code',
            order: 0,
            locale: 'settings.agentAccounts',
            inject: () => card,
          }, ClaudeCodeRouteCard),
        ))
      })
    })
  })
}
