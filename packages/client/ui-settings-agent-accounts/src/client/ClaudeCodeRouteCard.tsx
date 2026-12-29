/**
 * The Claude Code model route's card on the Models page: the switch that runs the route, the sign-in of the CLI it
 * uses, and where an Anthropic API key goes instead. The card stays while the route is off, so the switch is always
 * there to find.
 */
import { useEffect, useId } from 'react'
import { Button, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ClaudeCodeLoginCommand } from '@deepseek-ai/dsh-agent-accounts/types'
// Type-only: the Models page's SlotMap merge (the 'settings.models.account-routes' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { LoginCommand, OUTCOME_TEXT, routeStatusView, type Translate } from './AccountParts.tsx'
import type { AgentAccountsState } from './agent-accounts-controller.ts'
import { CLAUDE_CODE_ROUTE_ID, type ClaudeCodeRouteState } from './claude-code-route-controller.ts'
import css from './AgentAccountsSection.module.css'

/** The command shown while the route is off, when the Host has no registration that carries it. */
const LOGIN_COMMAND: ClaudeCodeLoginCommand = 'claude auth login'

/** Card actions and the state they share with the agent accounts page. */
export interface ClaudeCodeRouteCardInjected {
  hooks: {
    claudeCodeRoute: SnapshotStore<ClaudeCodeRouteState>
    agentAccounts: SnapshotStore<AgentAccountsState>
  }
  /** Read the switch and the sign-ins unless they were read. */
  ensure: () => void
  /** Read the switch again after a failed read. */
  retry: () => void
  /** Switch the route on or off. */
  setEnabled: (enabled: boolean) => void
  /** Check the route's sign-in again, or read the sign-ins again while the route has not registered its CLI. */
  check: () => void
}

/** Props assembled by the Models page renderer. */
export type ClaudeCodeRouteCardProps = PropsRuntime<'settings.models.account-routes'>
  & PropsLocale<'settings.agentAccounts'> & InjectFace<ClaudeCodeRouteCardInjected>

/**
 * The route's sign-in under its switch, while the route is on.
 * @param props - the sign-ins, the check action, and localized text.
 * @returns The sign-in line, its guidance, and the command that signs in.
 */
function RouteSignIn({ accounts, check, t }: {
  readonly accounts: AgentAccountsState
  readonly check: () => void
  readonly t: Translate
}) {
  const entry = accounts.accounts.find(candidate => candidate.id === CLAUDE_CODE_ROUTE_ID)
  const listing = accounts.phase === 'idle' || accounts.phase === 'loading'
  const checking = accounts.refreshing.includes(CLAUDE_CODE_ROUTE_ID) || (entry === undefined && listing)
  const view = routeStatusView(entry?.status, t)
  const line = view.method === undefined ? view.state : t('routeState', { state: view.state, method: view.method })
  const product = t('routeTitle')
  return (
    <div className={css.routeSignIn}>
      <div className={css.routeStatus}>
        <p className={css.state} role="status">
          <StateDot state={checking ? 'ongoing' : view.dot} />
          <span>{checking ? t('refreshing') : line}</span>
        </p>
        <Button variant="outline" size="sm" disabled={checking} aria-label={t('refreshLabel', { product })} onClick={check}>
          {t('refresh')}
        </Button>
      </div>
      {checking || view.hint === undefined ? null : <p className={css.hint}>{view.hint}</p>}
      {entry?.customConfigDir === true
        ? <p className={css.hint}>{t('customConfigDirHint', { product: entry.product, variable: entry.configDirVariable })}</p>
        : null}
      {!checking && view.command && entry !== undefined ? <LoginCommand command={entry.loginCommand} product={product} t={t} /> : null}
      {accounts.refreshFailed.includes(CLAUDE_CODE_ROUTE_ID) ? <p className={css.error} role="alert">{t('refreshFailed')}</p> : null}
    </div>
  )
}

/**
 * Render the Claude Code route's switch, its CLI's sign-in while it is on or the sign-in command while it is off, and
 * the API-key alternative.
 * @param props - Card actions, the shared state Hooks, and localized text.
 * @returns One card in the Models page's provider list.
 */
export function ClaudeCodeRouteCard({
  useClaudeCodeRoute, useAgentAccounts, ensure, retry, setEnabled, check, t,
}: ClaudeCodeRouteCardProps) {
  const route = useClaudeCodeRoute(value => value)
  const accounts = useAgentAccounts(value => value)
  const titleId = useId()
  useEffect(() => { ensure() }, [ensure])
  const enabled = route.bundle?.enabled === true
  const outcomeClass = route.outcome === 'failed' ? css.error : css.hint
  return (
    <li className={css.routeCard} aria-labelledby={titleId}>
      <div className={css.routeHead}>
        <h3 id={titleId} className={css.product}>{t('routeTitle')}</h3>
        {route.bundle === null ? null : (
          <Switch className={css.routeSwitch} checked={enabled} onChange={setEnabled} label={t('routeSwitchLabel')}
            disabled={route.switching || route.bundle.locked || route.phase !== 'ready'} />
        )}
      </div>
      <p className={css.hint}>{t('routeIntro')}</p>
      {route.phase === 'loading' && route.bundle === null ? <p className={css.hint} role="status">{t('routeLoading')}</p> : null}
      {route.phase === 'failed'
        ? (
          <div className={css.failure} role="alert">
            <p className={css.error}>{t('routeLoadFailed')}</p>
            <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
          </div>
        )
        : null}
      {route.phase === 'ready' && route.bundle === null ? <p className={css.hint}>{t('routeMissing')}</p> : null}
      {route.bundle?.locked === true ? <p className={css.hint}>{t('routeLocked')}</p> : null}
      {route.outcome === null
        ? null
        : <p className={outcomeClass} role="status">{t(OUTCOME_TEXT[route.outcome])}</p>}
      {enabled && !route.switching ? <RouteSignIn accounts={accounts} check={check} t={t} /> : null}
      {route.bundle !== null && !enabled
        ? (
          <>
            <p className={css.hint}>{t('routeOffHint')}</p>
            <LoginCommand command={LOGIN_COMMAND} product={t('routeTitle')} t={t} />
          </>
        )
        : null}
      <p className={css.routeChoice}>{t('routeChoice')}</p>
    </li>
  )
}
