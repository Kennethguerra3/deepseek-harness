/** The agent CLI accounts settings page: one read-only card per CLI with its sign-in state and method. */
import { useCallback, useEffect } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AgentAccountEntry, AgentAccountStatus, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { installationView, LoginCommand, methodText, OUTCOME_TEXT, routeStatusView, type StatusView, type Translate } from './AccountParts.tsx'
import type { AgentAccountsState } from './agent-accounts-controller.ts'
import { CLAUDE_CODE_ROUTE_ID, type ClaudeCodeRouteState } from './claude-code-route-controller.ts'
import css from './AgentAccountsSection.module.css'

/** Page actions and the controller state they share. */
export interface AgentAccountsSectionInjected {
  hooks: {
    agentAccounts: SnapshotStore<AgentAccountsState>
    /** The Claude Code model route's switch, offered on the empty page. */
    claudeCodeRoute: SnapshotStore<ClaudeCodeRouteState>
    /** Whether the Plugins page can be opened from here. */
    pluginsReachable: SnapshotStore<boolean>
  }
  /** Read every CLI's status. */
  load: () => Promise<void>
  /** Check one CLI's status again. */
  refresh: (id: AgentCliId) => Promise<void>
  /** Read whether the Claude Code model route is on, unless it was read. */
  ensureRoute: () => void
  /** Turn the Claude Code model route on; its CLI then registers and its card appears. */
  enableRoute: () => void
  /** Show the Plugins page's list, where the subagents are installed. */
  openPlugins: () => void
}

/** Props assembled by the settings renderer. */
export type AgentAccountsSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<'settings.agentAccounts'> & InjectFace<AgentAccountsSectionInjected>

/** What the status of a CLI that runs subagents shows. */
function subagentStatusView(status: AgentAccountStatus, t: Translate): StatusView {
  switch (status.state) {
    case 'signed-in':
      return {
        dot: 'done', state: t('signedIn'), method: methodText(status, t),
        hint: status.method === 'api-key' ? t('apiKeyHint') : undefined, command: false,
      }
    case 'signed-out':
      return { dot: 'error', state: t('signedOut'), method: t('methodNone'), hint: t('signInHint'), command: true }
    case 'not-installed':
    case 'unverifiable':
      return installationView(status.state, t)
    case 'unknown':
      return { dot: 'warning', state: t('unknown'), method: undefined, hint: t('unknownHint'), command: false }
    /* v8 ignore next -- the Host sends only the five status states. */
    default: return assertNever(status)
  }
}

function AccountCard({ entry, title, refreshing, refreshFailed, refresh, t }: {
  readonly entry: AgentAccountEntry
  /** The name {@link titleOf} gives the entry. */
  readonly title: string
  readonly refreshing: boolean
  readonly refreshFailed: boolean
  readonly refresh: (id: AgentCliId) => Promise<void>
  readonly t: Translate
}) {
  const view = entry.id === CLAUDE_CODE_ROUTE_ID ? routeStatusView(entry.status, t) : subagentStatusView(entry.status, t)
  const check = useCallback((): void => { void refresh(entry.id) }, [refresh, entry.id])
  return (
    <li className={css.card} aria-label={title}>
      <div className={css.cardHeader}>
        <h3 className={css.product}>{title}</h3>
        <Button variant="outline" size="sm" disabled={refreshing} aria-label={t('refreshLabel', { product: title })}
          onClick={check}>
          {t('refresh')}
        </Button>
      </div>
      <p className={css.state}>
        <StateDot state={refreshing ? 'ongoing' : view.dot} />
        <span>{refreshing ? t('refreshing') : view.state}</span>
      </p>
      {view.method === undefined ? null : (
        <dl className={css.facts}>
          <dt>{t('method')}</dt>
          <dd>{view.method}</dd>
        </dl>
      )}
      {view.hint === undefined ? null : <p className={css.hint}>{view.hint}</p>}
      {entry.customConfigDir
        ? <p className={css.hint}>{t('customConfigDirHint', { product: entry.product, variable: entry.configDirVariable })}</p>
        : null}
      {view.command ? <LoginCommand command={entry.loginCommand} product={title} t={t} /> : null}
      {refreshFailed ? <p className={css.error} role="alert">{t('refreshFailed')}</p> : null}
    </li>
  )
}

/** Placeholder cards while the first read is pending, one per CLI the page usually lists. */
function CardsSkeleton({ label }: { readonly label: string }) {
  return (
    <ul className={css.cards} role="status" aria-label={label} aria-busy="true">
      {[0, 1].map(index => (
        <li key={index} className={css.card} aria-hidden="true">
          <span className={`${css.skeletonBar} ${css.skeletonTitle} ${css.skeletonFill}`} />
          <span className={`${css.skeletonBar} ${css.skeletonLine} ${css.skeletonFill}`} />
        </li>
      ))}
    </ul>
  )
}

/**
 * Name one listed CLI: the model route by its own title; any other by its product, with the provider id where several
 * providers run that product, such as two Claude Code providers with different configuration folders.
 * @param entry - the CLI to name.
 * @param accounts - every listed CLI.
 * @param t - the translator.
 * @returns the entry's title.
 */
function titleOf({ id, product }: AgentAccountEntry, accounts: readonly AgentAccountEntry[], t: Translate): string {
  if (id === CLAUDE_CODE_ROUTE_ID) return t('routeTitle')
  const repeated = accounts.some(other => other.product === product && other.id !== id && other.id !== CLAUDE_CODE_ROUTE_ID)
  return repeated ? t('instanceTitle', { product, id }) : product
}

/**
 * What the empty page offers: turning on the Claude Code model route, whose CLI then registers here, and the Plugins
 * page, where the subagents are installed.
 * @param props - the route's switch, whether Plugins can be opened, the actions, and localized text.
 * @returns The notice and the actions available to the current Peer.
 */
function EmptyAccounts({ route, pluginsReachable, enableRoute, openPlugins, t }: {
  readonly route: ClaudeCodeRouteState
  readonly pluginsReachable: boolean
  readonly enableRoute: () => void
  readonly openPlugins: () => void
  readonly t: Translate
}) {
  const offerRoute = route.phase === 'ready' && route.bundle !== null && !route.bundle.enabled && !route.bundle.locked
  const enableButton = offerRoute
    ? <Button variant="outline" size="sm" disabled={route.switching} onClick={enableRoute}>{t('enableRoute')}</Button>
    : null
  const pluginsButton = pluginsReachable
    ? <Button variant="ghost" size="sm" onClick={openPlugins}>{t('openPlugins')}</Button>
    : null
  return (
    <div className={css.empty}>
      <p className={css.notice}>{t('empty')}</p>
      {enableButton === null && pluginsButton === null
        ? null
        : <div className={css.emptyActions}>{enableButton}{pluginsButton}</div>}
      {route.outcome === null ? null : <p className={css.hint} role="status">{t(OUTCOME_TEXT[route.outcome])}</p>}
    </div>
  )
}

/**
 * Render each registered agent CLI's sign-in state, method, and the terminal command that signs it in.
 * @param props - Page actions, the shared state Hooks, and localized text.
 * @returns The settings section.
 */
export function AgentAccountsSection({
  useAgentAccounts, useClaudeCodeRoute, usePluginsReachable, load, refresh, ensureRoute, enableRoute, openPlugins, close, t,
}: AgentAccountsSectionProps) {
  const state = useAgentAccounts(value => value)
  const route = useClaudeCodeRoute(value => value)
  const pluginsReachable = usePluginsReachable(value => value)
  useEffect(() => { void load() }, [load])
  useEffect(() => { ensureRoute() }, [ensureRoute])
  const retry = useCallback((): void => { void load() }, [load])
  const showPlugins = useCallback((): void => {
    close()
    openPlugins()
  }, [close, openPlugins])
  const waiting = state.phase === 'idle' || state.phase === 'loading'
  return (
    <section className={css.section}>
      <div className={css.header}>
        <h2 className={css.title}>{t('nav')}</h2>
        <p className={css.intro}>{t('intro')}</p>
      </div>
      {state.phase === 'failed'
        ? (
          <div className={css.failure} role="alert">
            <p className={css.error}>{t('loadFailed')}</p>
            <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
          </div>
        )
        : null}
      {waiting && state.accounts.length === 0 ? <CardsSkeleton label={t('loading')} /> : null}
      {state.phase === 'ready' && state.accounts.length === 0
        ? <EmptyAccounts route={route} pluginsReachable={pluginsReachable} enableRoute={enableRoute} openPlugins={showPlugins} t={t} />
        : null}
      {state.accounts.length === 0 ? null : (
        <ul className={css.cards}>
          {state.accounts.map(entry => (
            <AccountCard key={entry.id} entry={entry} refresh={refresh} t={t}
              title={titleOf(entry, state.accounts, t)}
              refreshing={state.refreshing.includes(entry.id)} refreshFailed={state.refreshFailed.includes(entry.id)} />
          ))}
        </ul>
      )}
    </section>
  )
}
