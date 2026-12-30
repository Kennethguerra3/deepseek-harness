/**
 * The agent CLI accounts settings page: one read-only card per CLI with its sign-in state and method, including the
 * CLIs the catalog knows while no plugin runs them.
 */
import { useCallback, useEffect } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AgentAccountEntry, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import {
  CardsSkeleton, CLI_STATUS_HINTS, isRouteEntry, LoginCommand, OutcomeNotice, routeEntryStatusView, routeStatusView, statusView,
  type StatusHints, type StatusView, type Translate,
} from './AccountParts.tsx'
import type { AgentAccountsState } from './agent-accounts-controller.ts'
import { activationKey, CLAUDE_CODE_ROUTE, CLAUDE_CODE_ROUTE_ID, type ActivationsState } from './activation-controller.ts'
import css from './AgentAccountsSection.module.css'

const ROUTE_KEY = activationKey(CLAUDE_CODE_ROUTE)

/** Page actions and the controller state they share. */
export interface AgentAccountsSectionInjected {
  hooks: {
    agentAccounts: SnapshotStore<AgentAccountsState>
    /** The uses' switches; the empty page offers the Claude Code model route's. */
    activations: SnapshotStore<ActivationsState>
    /** Whether the Plugins page can be opened from here. */
    pluginsReachable: SnapshotStore<boolean>
  }
  /** Read every CLI's status. */
  load: () => Promise<void>
  /** Check one CLI's status again. */
  refresh: (id: AgentCliId) => Promise<void>
  /** Read the uses' switches, unless they were read. */
  ensureActivations: () => void
  /** Turn the Claude Code model route on; its CLI then registers and its card appears. */
  enableRoute: () => void
  /** Show the Plugins page's list, where the subagents are installed. */
  openPlugins: () => void
}

/** Props assembled by the settings renderer. */
export type AgentAccountsSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<'settings.agentAccounts'> & InjectFace<AgentAccountsSectionInjected>

/** The guidance of a CLI that a subagent provider runs. */
const SUBAGENT_STATUS_HINTS: StatusHints = { signedOut: 'signInHint', unknown: 'unknownHint' }

/**
 * What one entry's status shows: the Claude Code route's in its own terms, another route's with a warning for a sign-in
 * that route refuses, and a catalog entry's apart from subagent runs.
 */
function statusViewOf(entry: AgentAccountEntry, t: Translate): StatusView {
  if (entry.id === CLAUDE_CODE_ROUTE_ID) return routeStatusView(entry.status, t)
  if (isRouteEntry(entry)) return routeEntryStatusView(entry, t)
  return statusView(entry.status, entry.candidate === true ? CLI_STATUS_HINTS : SUBAGENT_STATUS_HINTS, t)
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
  const view = statusViewOf(entry, t)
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
      {entry.candidate === true ? <p className={css.hint}>{t('notInUse')}</p> : null}
      {refreshFailed ? <p className={css.error} role="alert">{t('refreshFailed')}</p> : null}
    </li>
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
 * page, where the subagents are installed. The page is empty only while the Host lists no CLI, not even the catalog's.
 * @param props - the switches, whether Plugins can be opened, the actions, and localized text.
 * @returns The notice and the actions available to the current Peer.
 */
function EmptyAccounts({ activations, pluginsReachable, enableRoute, openPlugins, t }: {
  readonly activations: ActivationsState
  readonly pluginsReachable: boolean
  readonly enableRoute: () => void
  readonly openPlugins: () => void
  readonly t: Translate
}) {
  const route = activations.views[ROUTE_KEY]
  const offerRoute = activations.phase === 'ready' && route?.installed === true && !route.enabled && !route.locked
  const enableButton = offerRoute
    ? <Button variant="outline" size="sm" disabled={activations.switching !== null} onClick={enableRoute}>{t('enableRoute')}</Button>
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
      {activations.outcome?.key === ROUTE_KEY
        ? <OutcomeNotice outcome={activations.outcome.outcome} product={t('routeTitle')} t={t} />
        : null}
    </div>
  )
}

/**
 * Render each listed agent CLI's sign-in state, method, and the terminal command that signs it in.
 * @param props - Page actions, the shared state Hooks, and localized text.
 * @returns The settings section.
 */
export function AgentAccountsSection({
  useAgentAccounts, useActivations, usePluginsReachable, load, refresh, ensureActivations, enableRoute, openPlugins, close, t,
}: AgentAccountsSectionProps) {
  const state = useAgentAccounts(value => value)
  const activations = useActivations(value => value)
  const pluginsReachable = usePluginsReachable(value => value)
  useEffect(() => { void load() }, [load])
  useEffect(() => { ensureActivations() }, [ensureActivations])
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
      {waiting && state.accounts.length === 0
        ? <CardsSkeleton label={t('loading')} listClass={css.cards} cardClass={css.card} />
        : null}
      {state.phase === 'ready' && state.accounts.length === 0
        ? (
          <EmptyAccounts activations={activations} pluginsReachable={pluginsReachable} enableRoute={enableRoute}
            openPlugins={showPlugins} t={t} />
        )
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
