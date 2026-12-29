/**
 * The agent CLI accounts settings page, browser half: one read-only card per CLI that a subagent provider registered
 * with the Host's `agentAccounts` Remote, with its sign-in state, method, and the terminal command that signs it in.
 * The page appears while the Host serves that Remote and the current Peer may list it; the owner always may.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the settings shell's SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the ctx.remote Context merge and the connection reset event.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: the ctx.remoteAccess Context merge.
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type { Context } from '@deepseek-ai/cordis'
import { AgentAccountsController } from './agent-accounts-controller.ts'
import { AgentAccountsSection, type AgentAccountsSectionInjected } from './AgentAccountsSection.tsx'
import { en, zh, ja, es, fr, de, ru, pt, type AgentAccountsLocaleKey } from './locales.ts'

export type { AgentAccountsSectionInjected, AgentAccountsSectionProps } from './AgentAccountsSection.tsx'
export type { AgentAccountsState } from './agent-accounts-controller.ts'
export type { AgentAccountsLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Agent CLI accounts settings page copy. */
    'settings.agentAccounts': AgentAccountsLocaleKey
  }
}

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess']

/**
 * Register the page's copy, and the page itself while the Host serves `agentAccounts` and the Peer may list it.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('settings.agentAccounts', { en, zh, ja, es, fr, de, ru, pt }),
    'ui-settings-agent-accounts: dictionaries')
  const t = ctx.locale.bind('settings.agentAccounts')
  ctx.inject(['remote:agentAccounts'], (scope) => {
    const controller = new AgentAccountsController(scope.remote.agentAccounts)
    scope.effect(() => () => { controller.dispose() }, 'ui-settings-agent-accounts: answers')
    scope.effect(
      () => scope.on('connection/reset', () => { void controller.reconnect() }),
      'ui-settings-agent-accounts: connection generation',
    )
    const injected = (): AgentAccountsSectionInjected => ({
      hooks: { agentAccounts: controller.store },
      load: () => controller.load(),
      refresh: id => controller.refresh(id),
    })
    scope.remoteAccess.whenAccess('agentAccounts/list', () => scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section',
      id: 'agent-accounts',
      // After Remote connection (25): the pages that configure dsh come before one that only reports on outside CLIs.
      order: 30,
      label: () => t('nav'),
      locale: 'settings.agentAccounts',
      inject: injected,
    }, AgentAccountsSection)))
  })
}
