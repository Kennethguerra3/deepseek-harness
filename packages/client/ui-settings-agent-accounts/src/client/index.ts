/**
 * The agent CLI accounts settings page, browser half: one read-only card per CLI that a subagent provider, a model
 * route, or the catalog of known agent CLIs registered with the Host's `agentAccounts` Remote, with its sign-in state,
 * method, and the terminal command that signs it in. The page appears while the Host serves that Remote and the current
 * Peer may list it; the owner always may. The same plugin puts the Subscriptions section on the Models page: a card per
 * CLI the catalog names, with its sign-in, its subscription's usage limit, and the switches that turn its uses on through
 * the Host plugin manager.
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
import { ActivationsController, CLAUDE_CODE_ROUTE, type ActivationTarget } from './activation-controller.ts'
import { SubscriptionsSection, type SubscriptionsSectionInjected } from './SubscriptionsSection.tsx'
import { en, zh, ja, es, fr, de, ru, pt, type AgentAccountsLocaleKey } from './locales.ts'

export type { AgentAccountsSectionInjected, AgentAccountsSectionProps } from './AgentAccountsSection.tsx'
export type { AgentAccountsState } from './agent-accounts-controller.ts'
export type { SubscriptionsSectionInjected, SubscriptionsSectionProps } from './SubscriptionsSection.tsx'
export type { ActivationsState, ActivationTarget, ActivationView, SwitchOutcome } from './activation-controller.ts'
export type { AgentAccountsLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Agent CLI accounts settings page and Subscriptions section copy. */
    'settings.agentAccounts': AgentAccountsLocaleKey
  }
}

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess']

/**
 * Register the page's copy; the page itself while the Host serves `agentAccounts` and the Peer may list it; and the
 * Subscriptions section on the Models page while the Peer may also switch the profile's bundles.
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
    const activations = new ActivationsController([CLAUDE_CODE_ROUTE])
    scope.effect(() => () => {
      controller.dispose()
      activations.dispose()
    }, 'ui-settings-agent-accounts: answers')
    // Each list read names the uses the catalog knows; one the switches have not read is read then.
    scope.effect(() => controller.store.subscribe(() => {
      activations.track(controller.store.getSnapshot().accounts.flatMap(entry => entry.activations ?? []))
    }), 'ui-settings-agent-accounts: catalog uses')
    scope.effect(() => {
      const disposers = [
        scope.on('connection/reset', () => {
          void controller.reconnect()
          activations.changed()
        }),
        // A plugin that loads or unloads registers or withdraws its CLI, and may be one of the uses' bundles or rows.
        scope.remote.$on('plugin-manager/changed', () => {
          controller.changed()
          activations.changed()
        }),
        scope.remote.$on('llm/adapters-updated', () => { controller.changed() }),
      ]
      return () => { for (const dispose of disposers) dispose() }
    }, 'ui-settings-agent-accounts: Host invalidations')
    const setEnabled = (target: ActivationTarget, enabled: boolean): void => {
      void activations.setEnabled(target, enabled).then(() => { controller.changed() })
    }
    const injected = (): AgentAccountsSectionInjected => ({
      hooks: { agentAccounts: controller.store, activations: activations.store, pluginsReachable },
      load: () => controller.load(),
      refresh: id => controller.refresh(id),
      ensureActivations: () => { activations.ensure() },
      enableRoute: () => { setEnabled(CLAUDE_CODE_ROUTE, true) },
      openPlugins: () => { ctx.get('pluginNavigation')?.openList() },
    })
    const section: SubscriptionsSectionInjected = {
      hooks: { agentAccounts: controller.store, activations: activations.store, pluginsReachable, locale: ctx.locale },
      ensure: () => {
        activations.ensure()
        void controller.load()
      },
      retryAccounts: () => { void controller.load() },
      retryActivations: () => { void activations.load() },
      check: (id) => { void (id === undefined ? controller.reload() : controller.refresh(id)) },
      checkQuota: (id) => { void controller.refreshQuota(id) },
      setEnabled,
      openBundle: (bundle) => { ctx.get('pluginNavigation')?.openBundle(bundle) },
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
      // The switches are the owner's: the plugin manager answers no other Peer.
      manager.remoteAccess.whenAccess('pluginManager/setBundleEnabled', function* () {
        yield activations.attach(manager.remote.pluginManager)
        yield manager.remoteAccess.whenAccess('agentAccounts/list', () => manager.slots.inject(
          'settings.models.account-routes',
          () => manager.slots.register({
            name: 'settings.models.account-routes',
            id: 'subscriptions',
            order: 0,
            locale: 'settings.agentAccounts',
            inject: () => section,
          }, SubscriptionsSection),
        ))
      })
    })
  })
}
