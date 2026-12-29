/** The agent CLI accounts settings page: one read-only card per CLI with its sign-in state and method. */
import { useCallback, useEffect } from 'react'
import { Button, CommandText, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AgentAccountEntry, AgentAccountStatus, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AgentAccountsState } from './agent-accounts-controller.ts'
import css from './AgentAccountsSection.module.css'

/** Page actions and the controller state they share. */
export interface AgentAccountsSectionInjected {
  hooks: { agentAccounts: SnapshotStore<AgentAccountsState> }
  /** Read every CLI's status. */
  load: () => Promise<void>
  /** Check one CLI's status again. */
  refresh: (id: AgentCliId) => Promise<void>
}

/** Props assembled by the settings renderer. */
export type AgentAccountsSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<'settings.agentAccounts'> & InjectFace<AgentAccountsSectionInjected>

type Translate = AgentAccountsSectionProps['t']

/** What one status shows: its dot, its state label, its method (absent when unknown), and its guidance. */
interface StatusView {
  readonly dot: StateDotState
  readonly state: string
  readonly method: string | undefined
  readonly hint: string | undefined
}

function methodText(status: Extract<AgentAccountStatus, { state: 'signed-in' }>, t: Translate): string {
  switch (status.method) {
    case 'subscription':
      return status.plan === undefined ? t('methodSubscription') : t('methodSubscriptionPlan', { plan: status.plan })
    case 'api-key':
      return t('methodApiKey')
    case undefined:
      return t('methodOther')
    /* v8 ignore next -- the Host sends only the two classified methods. */
    default: return assertNever(status.method)
  }
}

function statusView(status: AgentAccountStatus, t: Translate): StatusView {
  switch (status.state) {
    case 'signed-in':
      return {
        dot: 'done', state: t('signedIn'), method: methodText(status, t),
        hint: status.method === 'api-key' ? t('apiKeyHint') : undefined,
      }
    case 'signed-out':
      return { dot: 'error', state: t('signedOut'), method: t('methodNone'), hint: t('signInHint') }
    case 'unknown':
      return { dot: 'warning', state: t('unknown'), method: undefined, hint: t('unknownHint') }
    /* v8 ignore next -- the Host sends only the three status states. */
    default: return assertNever(status)
  }
}

function AccountCard({ entry, title, refreshing, refreshFailed, refresh, t }: {
  readonly entry: AgentAccountEntry
  /** The product name, or the product and provider id when the page shows several instances of one CLI. */
  readonly title: string
  readonly refreshing: boolean
  readonly refreshFailed: boolean
  readonly refresh: (id: AgentCliId) => Promise<void>
  readonly t: Translate
}) {
  const view = statusView(entry.status, t)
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
      {entry.status.state === 'signed-out'
        ? <CommandText text={entry.loginCommand} label={t('commandLabel', { product: title })} className={css.command} />
        : null}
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
 * The products the page lists more than once, such as two Claude Code providers with different configuration folders;
 * their cards add the provider id to the product name.
 * @param accounts - every listed CLI.
 * @returns the repeated product names.
 */
function repeatedProducts(accounts: readonly AgentAccountEntry[]): ReadonlySet<string> {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const { product } of accounts) {
    if (seen.has(product)) repeated.add(product)
    seen.add(product)
  }
  return repeated
}

/**
 * Render each registered agent CLI's sign-in state, method, and the terminal command that signs it in.
 * @param props - Page actions, the shared state Hook, and localized text.
 * @returns The settings section.
 */
export function AgentAccountsSection({ useAgentAccounts, load, refresh, t }: AgentAccountsSectionProps) {
  const state = useAgentAccounts(value => value)
  useEffect(() => { void load() }, [load])
  const retry = useCallback((): void => { void load() }, [load])
  const waiting = state.phase === 'idle' || state.phase === 'loading'
  const repeated = repeatedProducts(state.accounts)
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
      {state.phase === 'ready' && state.accounts.length === 0 ? <p className={css.notice}>{t('empty')}</p> : null}
      {state.accounts.length === 0 ? null : (
        <ul className={css.cards}>
          {state.accounts.map(entry => (
            <AccountCard key={entry.id} entry={entry} refresh={refresh} t={t}
              title={repeated.has(entry.product) ? t('instanceTitle', { product: entry.product, id: entry.id }) : entry.product}
              refreshing={state.refreshing.includes(entry.id)} refreshFailed={state.refreshFailed.includes(entry.id)} />
          ))}
        </ul>
      )}
    </section>
  )
}
