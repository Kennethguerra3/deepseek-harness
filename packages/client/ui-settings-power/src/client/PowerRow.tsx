/** General settings row that turns the sleep hold on and shows what it is doing. */
import { useId } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PowerInhibitSettings, PowerInhibitState } from '../types.ts'
import type { PowerRowKey } from './locales.ts'
import type { PowerStateSnapshot } from './power-state.ts'
import css from './PowerRow.module.css'

/** Outcome of the last switch change: `saving` while the Host decides, `refused` when it did not save. */
export type PowerWrite = 'saving' | 'saved' | 'refused'

/** Setting, hold state, write outcome, and writer supplied by the plugin. */
export interface PowerRowInjected {
  hooks: {
    /** Accepted `power-inhibit` setting, bound as useSetting. */
    setting: ObservableSnapshot<ConfigFormSnapshot<PowerInhibitSettings>>
    /** Host sleep hold state, bound as useHold. */
    hold: ObservableSnapshot<PowerStateSnapshot>
    /** Last switch change, bound as useWrite. */
    write: ObservableSnapshot<PowerWrite>
  }
  /** Ask the Host to turn the sleep hold on or off. */
  setEnabled(enabled: boolean): void
}

/** Full Settings-row props. */
export type PowerRowProps =
  PropsRuntime<'settings.general.group.interaction.item'>
  & PropsLocale<'settings.power'>
  & InjectFace<PowerRowInjected>

/** States that add a line under the hint, and their tone. */
const STATUS: Partial<Record<PowerInhibitState, { readonly key: PowerRowKey; readonly tone: 'on' | 'muted' | 'error' }>> = {
  active: { key: 'active', tone: 'on' },
  unsupported: { key: 'unsupported', tone: 'muted' },
  failed: { key: 'failed', tone: 'error' },
}

/**
 * Render the switch, the hold state, and a refused save.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function PowerRow({ useSetting, useHold, useWrite, setEnabled, t }: PowerRowProps) {
  const setting = useSetting(value => value)
  const hold = useHold(value => value.state)
  const write = useWrite(value => value)
  const hintId = useId()
  const status = hold === null ? undefined : STATUS[hold]
  return <div className={css.row}>
    <div className={css.text}>
      <div className={css.title}>{t('title')}</div>
      <div id={hintId} className={css.hint}>{t('hint')}</div>
      {status !== undefined && <div className={css.status} data-tone={status.tone} role="status">{t(status.key)}</div>}
      {write === 'refused' && <div className={css.error} role="alert">{t('saveFailed')}</div>}
    </div>
    <Switch checked={setting.value?.enabled === true} label={t('switchLabel')} describedBy={hintId}
      disabled={write === 'saving' || setting.status !== 'ready' || !setting.writable}
      onChange={setEnabled} />
  </div>
}
