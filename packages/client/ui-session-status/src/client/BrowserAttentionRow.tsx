/** General settings row for the switch that shows Session reminders as browser notifications. */
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: declares the General settings item slots.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { BrowserAttentionAvailability, BrowserAttentionState } from './browser-attention.ts'
import type { SessionAttentionKey } from './locales.ts'
import css from './BrowserAttentionRow.module.css'

/** Browser reminder state and the switch handler supplied by the plugin. */
export interface BrowserAttentionRowInjected {
  hooks: { browserAttention: HostObservable<BrowserAttentionState> }
  /**
   * Turn browser reminders on or off; turning them on may open the browser's permission prompt.
   * @param enabled - requested value.
   */
  setEnabled(enabled: boolean): void
}

/** Full Settings-row props. */
export type BrowserAttentionRowProps =
  PropsRuntime<'settings.general.group.notifications.item'>
  & PropsLocale<'sessionAttention'>
  & InjectFace<BrowserAttentionRowInjected>

/**
 * Render the switch; it reads on only while the preference is on and the browser grants the permission.
 * @param props - Composed Settings slot props.
 * @returns the General settings row.
 */
export function BrowserAttentionRow({ useBrowserAttention, setEnabled, t }: BrowserAttentionRowProps) {
  const state = useBrowserAttention(value => value)
  const notice = noticeOf(state)
  return <div className={css.row}>
    <div>
      <div className={css.title}>{t('row.title')}</div>
      <div className={css.description}>{t('row.hint')}</div>
      {notice !== undefined && <div className={css.notice} role="status">{t(notice)}</div>}
    </div>
    <Switch checked={state.enabled && state.permission === 'granted'} label={t('row.switch')}
      disabled={state.availability !== 'available' || state.requesting} onChange={setEnabled} />
  </div>
}

/** Notice for each reason the browser cannot offer notifications in this window. */
const UNAVAILABLE_NOTICE: Readonly<Record<Exclude<BrowserAttentionAvailability, 'available'>, SessionAttentionKey>> = {
  insecure: 'row.insecure',
  unsupported: 'row.unsupported',
}

/**
 * Explain why the switch cannot show notifications.
 * @returns undefined while notifications are possible.
 */
function noticeOf(state: BrowserAttentionState): SessionAttentionKey | undefined {
  if (state.availability !== 'available') return UNAVAILABLE_NOTICE[state.availability]
  return state.permission === 'denied' ? 'row.denied' : undefined
}
