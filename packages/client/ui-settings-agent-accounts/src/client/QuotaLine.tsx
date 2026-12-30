/**
 * The usage limit line of a Subscriptions card: what the CLI last reported about its subscription's limit, when, and,
 * for a signed-in CLI with a usage command, the button that runs it. Nothing runs on a schedule: the line changes when a
 * request reports a limit and the list is read again, or when the user presses the button. While a CLI with a usage
 * command is not signed in, the line says the limit needs a sign-in and shows no earlier report, which may belong to
 * another account.
 */
import { useCallback, useMemo } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  AgentAccountEntry, AgentCliId, AgentQuotaState, AgentQuotaView, AgentQuotaWindow, AgentQuotaWindowKind,
} from '@deepseek-ai/dsh-agent-accounts/types'
import type { Translate } from './AccountParts.tsx'
import type { AgentAccountsState } from './agent-accounts-controller.ts'
import type { AgentAccountsLocaleKey } from './locales.ts'
import css from './AgentAccountsSection.module.css'

/** How close each state is to stopping requests. */
const STATE_RANK: Readonly<Record<AgentQuotaState, number>> = { reached: 2, warning: 1, ok: 0 }

/** The words of a named period; an unnamed one shows none. */
const WINDOW_TEXT: Readonly<Record<AgentQuotaWindowKind, AgentAccountsLocaleKey | undefined>> = {
  'five-hour': 'quotaFiveHour',
  'weekly': 'quotaWeekly',
  'weekly-model': 'quotaWeeklyModel',
  'other': undefined,
}

/** The words of a state that limits requests. */
const STATE_TEXT: Readonly<Record<AgentQuotaState, AgentAccountsLocaleKey | undefined>> = {
  reached: 'quotaReached',
  warning: 'quotaWarning',
  ok: undefined,
}

/** The class that colors a state that limits requests. */
const STATE_CLASS: Readonly<Record<AgentQuotaState, string | undefined>> = {
  reached: css.quotaReached,
  warning: css.quotaWarning,
  ok: undefined,
}

/** The formats of the active language. */
interface QuotaFormats {
  readonly time: Intl.DateTimeFormat
  readonly percent: Intl.NumberFormat
}

/**
 * The window closest to stopping requests: the most limiting state, then the largest share used, then the latest report.
 * @param windows - the windows of one report.
 * @returns the window the card shows, or undefined for an empty report.
 */
export function tightestWindow(windows: readonly AgentQuotaWindow[]): AgentQuotaWindow | undefined {
  return windows.toSorted((a, b) => (
    STATE_RANK[b.state] - STATE_RANK[a.state] || (b.used ?? -1) - (a.used ?? -1) || b.observedAt - a.observedAt
  ))[0]
}

/** One window in words: its period, the share used or that requests run, the limiting state, and the renewal time. */
function windowText(window: AgentQuotaWindow, formats: QuotaFormats, t: Translate): string {
  const period = WINDOW_TEXT[window.window]
  const state = STATE_TEXT[window.state]
  const share = window.used === undefined ? [] : [t('quotaUsed', { percent: formats.percent.format(window.used) })]
  const parts = [
    ...period === undefined ? [] : [t(period)],
    ...share.length === 0 && state === undefined ? [t('quotaAvailable')] : share,
    ...state === undefined ? [] : [t(state)],
    ...window.resetsAt === undefined ? [] : [t('quotaResets', { time: formats.time.format(window.resetsAt) })],
  ]
  return parts.join(t('quotaSeparator'))
}

/** What the line says about one CLI's limits. */
function quotaText(
  quota: AgentQuotaView | undefined, shown: AgentQuotaWindow | undefined, needsSignIn: boolean, formats: QuotaFormats, t: Translate,
): string {
  if (quota === undefined) return t('quotaNotReported')
  if (needsSignIn) return t('quotaNeedsSignIn')
  if (shown !== undefined) return windowText(shown, formats, t)
  if (quota.report.state === 'pending') return t(quota.source === 'requests' ? 'quotaAfterRequest' : 'quotaNotChecked')
  return t('quotaNotReturned')
}

/**
 * The usage limit line, its report time, the button of a CLI with a usage command, and a notice when that command could
 * not be asked for.
 * @param props - the card's entry, the shared state, the check action, the active language, and localized text.
 * @returns The line and its notes.
 */
export function QuotaLine({ entry, accounts, checkQuota, locale, t }: {
  readonly entry: AgentAccountEntry
  readonly accounts: AgentAccountsState
  readonly checkQuota: (id: AgentCliId) => void
  readonly locale: string
  readonly t: Translate
}) {
  const { id, product, quota, status } = entry
  const formats = useMemo((): QuotaFormats => ({
    time: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    percent: new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }),
  }), [locale])
  const check = useCallback((): void => { checkQuota(id) }, [checkQuota, id])
  const checking = accounts.quotaRefreshing.includes(id)
  // The Host runs a usage command only for a signed-in CLI, so the button is offered only then.
  const needsSignIn = quota?.source === 'command' && status.state !== 'signed-in'
  const shown = quota?.report.state === 'reported' && !needsSignIn ? tightestWindow(quota.report.windows) : undefined
  const stateClass = shown === undefined || checking ? undefined : STATE_CLASS[shown.state]
  return (
    <>
      <div className={css.cardStatus}>
        <p className={css.quota}>
          <span className={css.quotaLabel}>{t('quotaTitle')}</span>
          <span className={stateClass}>{checking ? t('refreshing') : quotaText(quota, shown, needsSignIn, formats, t)}</span>
        </p>
        {quota?.source === 'command' && !needsSignIn
          ? (
            <Button variant="outline" size="sm" disabled={checking} aria-label={t('quotaRefreshLabel', { product })}
              onClick={check}>
              {t('quotaRefresh')}
            </Button>
          )
          : null}
      </div>
      {shown === undefined || checking
        ? null
        : <p className={css.hint}>{t('quotaObserved', { time: formats.time.format(shown.observedAt) })}</p>}
      {accounts.quotaRefreshFailed.includes(id) ? <p className={css.error} role="alert">{t('quotaRefreshFailed')}</p> : null}
    </>
  )
}
