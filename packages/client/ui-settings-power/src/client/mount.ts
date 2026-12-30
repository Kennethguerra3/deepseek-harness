/** Remote contribution and settings row registration of the sleep hold. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-power/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { PowerInhibitSettings } from '../types.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { PowerRow, type PowerRowInjected, type PowerWrite } from './PowerRow.tsx'
import { PowerStateFeed } from './power-state.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Sleep hold settings row copy. */
    'settings.power': keyof typeof en
  }
}

/** Services required before the Remote contribution mounts. */
export const inject = ['remote', 'slots', 'locale', 'configForms']

/** The Loader entry id of the sleep hold service, which names its settings form. */
export const POWER_INHIBIT_ENTRY = 'power-inhibit'

/**
 * Save the switch through the settings form; a refusal or transport failure leaves the accepted value on screen.
 * @param form - the `power-inhibit` settings form.
 * @param write - outcome of the last change.
 * @param enabled - requested value.
 */
async function saveEnabled(form: ConfigForm<PowerInhibitSettings>, write: SnapshotStore<PowerWrite>, enabled: boolean): Promise<void> {
  if (write.getSnapshot() === 'saving') return
  write.set('saving')
  const saved = await form.set('enabled', enabled).catch((_failure: unknown) => false)
  write.set(saved ? 'saved' : 'refused')
}

function registerRow(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'power-inhibit-ui: dictionaries')
  const form = ctx.configForms.get<PowerInhibitSettings>(POWER_INHIBIT_ENTRY)
  const write = createSnapshotStore<PowerWrite>('saved')
  const hold = new PowerStateFeed(
    signal => ctx.remote.powerInhibitUi.follow(signal),
    listener => ctx.on('connection/reset', listener),
  )
  ctx.effect(() => () => { hold.close() }, 'power-inhibit-ui: state stream')
  const face = (): PowerRowInjected => ({
    hooks: { setting: form, hold, write },
    setEnabled: (enabled) => { void saveEnabled(form, write, enabled) },
  })
  ctx.effect(() => ctx.configForms.whileServed([POWER_INHIBIT_ENTRY], () => ctx.slots.inject(
    'settings.general.group.interaction.item',
    () => ctx.slots.register({
      name: 'settings.general.group.interaction.item', id: POWER_INHIBIT_ENTRY, order: 30, locale: NS, inject: face,
    }, PowerRow),
  )), 'power-inhibit-ui: settings row')
}

/**
 * Mount the sleep hold Remote, then the row that reads it; the row is withdrawn before the Remote.
 * @param ctx - client plugin lifetime.
 * @param contribution - generated `powerInhibitUi` Remote definitions.
 * @returns the disposer that removes both.
 */
export async function mountPowerUi(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const row = ctx.inject(['remote:powerInhibitUi', ...inject.slice(1)], registerRow)
  try {
    await row
  } catch (error) {
    await row.dispose()
    await unmountRemote()
    throw error
  }
  return async () => {
    await row.dispose()
    await unmountRemote()
  }
}
