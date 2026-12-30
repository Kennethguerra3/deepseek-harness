/**
 * The Subscriptions section on the Models page: one card per agent CLI that the catalog names, with whether it is
 * installed and signed in, what it last reported about its subscription's usage limit, and a switch for each of its
 * uses, such as the Claude Code model route or a subagent. The section stays while every use is off, so each switch is
 * always there to find.
 */
import { useCallback, useEffect, useId, type MouseEvent } from 'react'
import { Button, closeTopModal, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AgentAccountEntry, AgentCliActivation, AgentCliId, AgentCliRole, ClaudeCodeLoginCommand,
} from '@deepseek-ai/dsh-agent-accounts/types'
// Type-only: the Models page's SlotMap merge (the 'settings.models.account-routes' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import {
  CardsSkeleton, CLI_STATUS_HINTS, isRouteEntry, LoginCommand, OutcomeNotice, routeEntryStatusView, routeStatusView, stateLine,
  statusView, type StatusView, type Translate,
} from './AccountParts.tsx'
import type { AgentAccountsState } from './agent-accounts-controller.ts'
import {
  activationKey, CLAUDE_CODE_ROUTE, CLAUDE_CODE_ROUTE_BUNDLE, CLAUDE_CODE_ROUTE_ID, CODEX_ROUTE_BUNDLE, type ActivationsState,
  type ActivationTarget,
} from './activation-controller.ts'
import type { AgentAccountsLocaleKey } from './locales.ts'
import { QuotaLine } from './QuotaLine.tsx'
import css from './AgentAccountsSection.module.css'

/** The command shown while the Claude Code route is off and the Host lists no Claude Code CLI. */
const LOGIN_COMMAND: ClaudeCodeLoginCommand = 'claude auth login'

/**
 * Subagent bundles whose CLI never gets a model route. Antigravity's terms forbid repurposing its harness as a raw model
 * proxy for an external agent loop, so its card says it runs only as a subagent.
 */
const SUBAGENT_ONLY_BUNDLES: ReadonlySet<string> = new Set(['@deepseek-ai/dsh-subagent-antigravity'])

/** What the row of a use that Plugins has not installed yet says, by the use's role. */
const ON_DEMAND_HINT = {
  route: 'onDemandRouteHint',
  subagent: 'onDemandHint',
} as const satisfies Record<AgentCliRole, AgentAccountsLocaleKey>

/** Section actions and the state they share with the agent accounts page. */
export interface SubscriptionsSectionInjected {
  hooks: {
    agentAccounts: SnapshotStore<AgentAccountsState>
    activations: SnapshotStore<ActivationsState>
    /** Whether the Plugins page can be opened from here. */
    pluginsReachable: SnapshotStore<boolean>
    /** The active language, which formats the usage limit's times and shares. */
    locale: ObservableSnapshot<LocaleSnapshot>
  }
  /** Read the sign-ins and the switches unless they were read. */
  ensure: () => void
  /** Read the sign-ins again after a failed read. */
  retryAccounts: () => void
  /** Read the switches again after a failed read. */
  retryActivations: () => void
  /**
   * Check one CLI's sign-in again.
   * @param id - the listed CLI; undefined reads every sign-in again, as while the Claude Code route has not registered.
   */
  check: (id: AgentCliId | undefined) => void
  /** Run the usage command that one CLI's card shows the limit of. */
  checkQuota: (id: AgentCliId) => void
  /** Switch one use on or off. */
  setEnabled: (target: ActivationTarget, enabled: boolean) => void
  /** Show a bundle's page in Plugins, where an on-demand bundle is downloaded and installed. */
  openBundle: (bundle: string) => void
}

/** Props assembled by the Models page renderer. */
export type SubscriptionsSectionProps = PropsRuntime<'settings.models.account-routes'>
  & PropsLocale<'settings.agentAccounts'> & InjectFace<SubscriptionsSectionInjected>

/** One card: a product, the entry whose status it shows, and its uses. */
interface Product {
  readonly title: string
  /** The entry of the product's model route when listed, else the product's first entry; undefined when none is listed. */
  readonly entry: AgentAccountEntry | undefined
  readonly activations: readonly AgentCliActivation[]
}

/**
 * Group the listed CLIs that the catalog gives uses by product, in list order. Claude Code always has a card, so its
 * route's switch stays while the list is unavailable or names no Claude Code use.
 * @param accounts - every listed CLI.
 * @param t - the translator.
 * @returns one product per card.
 */
function productsOf(accounts: readonly AgentAccountEntry[], t: Translate): Product[] {
  const groups = new Map<string, Product>()
  for (const entry of accounts) {
    const { activations } = entry
    if (activations === undefined) continue
    const known = groups.get(entry.product)
    if (known === undefined) groups.set(entry.product, { title: entry.product, entry, activations })
    // Several plugins may run one product, such as the route and a subagent; the route's sign-in is the card's, whichever
    // of them loaded first.
    else if (entry.id === CLAUDE_CODE_ROUTE_ID || isRouteEntry(entry)) groups.set(entry.product, { ...known, entry })
  }
  const products = [...groups.values()]
  if (!products.some(product => product.activations.some(use => use.bundle === CLAUDE_CODE_ROUTE_BUNDLE))) {
    products.unshift({
      title: t('claudeCodeProduct'),
      entry: accounts.find(entry => entry.id === CLAUDE_CODE_ROUTE_ID),
      activations: [CLAUDE_CODE_ROUTE],
    })
  }
  return products
}

/**
 * What a listed CLI's status shows on its card.
 * @param product - the card's product and uses.
 * @param entry - the entry whose status the card shows.
 * @param installed - whether Plugins has installed the bundle of one of the product's uses.
 * @param t - the translator.
 * @returns the view.
 */
function cardView(product: Product, entry: AgentAccountEntry, installed: boolean, t: Translate): StatusView {
  if (entry.id === CLAUDE_CODE_ROUTE_ID) return routeStatusView(entry.status, t)
  // The route refuses a sign-in other than a subscription, so its card warns instead of reading as ready.
  if (isRouteEntry(entry)) return routeEntryStatusView(entry, t)
  const view = statusView(entry.status, CLI_STATUS_HINTS, t)
  // Only the catalog's entry looks for the CLI on PATH; a loaded plugin's entry checks the copy that plugin runs.
  if (entry.status.state !== 'not-installed' || entry.candidate !== true) return view
  // A CLI that only on-demand bundles run arrives with whichever of them Plugins downloads, and its copy is checked
  // once one of those bundles' uses is on.
  if (!product.activations.every(use => use.onDemand)) return view
  return { ...view, hint: t(installed ? 'notInstalledBundleOff' : 'notInstalledWithBundle') }
}

/**
 * The card's sign-in: the state line, its guidance, and the command that signs in.
 * @param props - the product, the sign-ins, whether its model route runs, whether one of its uses is installed, the
 *   check action, and localized text.
 * @returns The status block.
 */
function CardStatus({ product, accounts, routeOn, installed, check, t }: {
  readonly product: Product
  readonly accounts: AgentAccountsState
  readonly routeOn: boolean
  readonly installed: boolean
  readonly check: (id: AgentCliId | undefined) => void
  readonly t: Translate
}) {
  const { entry, title } = product
  const id = entry?.id
  const recheck = useCallback((): void => { check(id) }, [check, id])
  const listing = accounts.phase === 'idle' || accounts.phase === 'loading'
  const checking = entry === undefined ? listing : accounts.refreshing.includes(entry.id)
  // Unlisted Claude Code: a running route has not registered yet; a route that is off can still be signed in first.
  if (entry === undefined && !routeOn && !checking) {
    return (
      <>
        <p className={css.hint}>{t('routeOffHint')}</p>
        <LoginCommand command={LOGIN_COMMAND} product={title} t={t} />
      </>
    )
  }
  const view = entry === undefined ? routeStatusView(undefined, t) : cardView(product, entry, installed, t)
  return (
    <>
      <div className={css.cardStatus}>
        <p className={css.state} role="status">
          <StateDot state={checking ? 'ongoing' : view.dot} />
          <span>{checking ? t('refreshing') : stateLine(entry?.status, view, t)}</span>
        </p>
        <Button variant="outline" size="sm" disabled={checking} aria-label={t('refreshLabel', { product: title })}
          onClick={recheck}>
          {t('refresh')}
        </Button>
      </div>
      {checking || view.hint === undefined ? null : <p className={css.hint}>{view.hint}</p>}
      {entry?.customConfigDir === true
        ? <p className={css.hint}>{t('customConfigDirHint', { product: entry.product, variable: entry.configDirVariable })}</p>
        : null}
      {!checking && view.command && entry !== undefined ? <LoginCommand command={entry.loginCommand} product={title} t={t} /> : null}
      {entry !== undefined && accounts.refreshFailed.includes(entry.id)
        ? <p className={css.error} role="alert">{t('refreshFailed')}</p>
        : null}
    </>
  )
}

/**
 * What a model route's row says the route does: Claude Code's introduction, Codex's read-only sandbox, or the read-only
 * workspace tools of the other routes.
 * @param use - the route.
 * @param product - the product's name.
 * @param t - the translator.
 * @returns The row's hint.
 */
function routeHint(use: AgentCliActivation, product: string, t: Translate): string {
  if (use.bundle === CLAUDE_CODE_ROUTE_BUNDLE) return t('routeIntro')
  if (use.bundle === CODEX_ROUTE_BUNDLE) return t('codexModelHint', { product })
  return t('useAsModelHint', { product })
}

/**
 * One use's row: its name, what it does, and the switch, or the way to install a bundle that Plugins downloads.
 * @param props - the use, the product's name, the row's words, the switches, and the actions.
 * @returns One list item.
 */
function UseRow({ activation, product, label, hint, state, pluginsReachable, setEnabled, openBundle, t }: {
  readonly activation: AgentCliActivation
  readonly product: string
  readonly label: string
  readonly hint: string
  readonly state: ActivationsState
  readonly pluginsReachable: boolean
  readonly setEnabled: (target: ActivationTarget, enabled: boolean) => void
  readonly openBundle: (bundle: string) => void
  readonly t: Translate
}) {
  const hintId = useId()
  const key = activationKey(activation)
  // Undefined until a read covers the use; the row then shows no switch rather than a guessed one.
  const view = state.views[key]
  const install = useCallback((event: MouseEvent<HTMLButtonElement>): void => {
    // Leave Settings first: the Plugins page opens behind its dialog.
    closeTopModal(event.currentTarget.ownerDocument)
    openBundle(activation.bundle)
  }, [openBundle, activation.bundle])
  const toggle = useCallback((next: boolean): void => { setEnabled(activation, next) }, [setEnabled, activation])
  return (
    <li className={css.use}>
      <div className={css.useHead}>
        <span className={css.useLabel}>{label}</span>
        {view?.installed === true
          ? (
            <Switch className={css.useAction} checked={view.enabled} label={t('switchLabel', { action: label, product })}
              describedBy={hintId} disabled={state.switching !== null || view.locked || state.phase !== 'ready'}
              onChange={toggle} />
          )
          : null}
        {view?.installed === false && pluginsReachable
          ? <Button className={css.useAction} variant="outline" size="sm" onClick={install}>{t('installInPlugins')}</Button>
          : null}
      </div>
      <p id={hintId} className={css.hint}>{hint}</p>
      {view === null ? <p className={css.hint}>{t('useMissing')}</p> : null}
      {view?.installed === false
        ? <p className={css.hint}>{t(ON_DEMAND_HINT[activation.role])}</p>
        : null}
      {view?.locked === true ? <p className={css.hint}>{t('switchLocked')}</p> : null}
      {state.outcome?.key === key ? <OutcomeNotice outcome={state.outcome.outcome} product={product} t={t} /> : null}
    </li>
  )
}

/**
 * One product's card: its sign-in and usage limit, then its model use and its subagent uses. A product the catalog gives
 * no model route shows no model row, except a subagent-only one, which says why; a route the catalog adds later shows its
 * switch here. A CLI that is not installed, or that the Host does not list, shows no usage limit.
 * @param props - the product, the shared state, the section's actions, and the active language.
 * @returns One list item.
 */
function SubscriptionCard({
  product, accounts, activations, pluginsReachable, check, checkQuota, setEnabled, openBundle, locale, t,
}: {
  readonly product: Product
  readonly accounts: AgentAccountsState
  readonly activations: ActivationsState
  readonly pluginsReachable: boolean
  readonly check: (id: AgentCliId | undefined) => void
  readonly checkQuota: (id: AgentCliId) => void
  readonly setEnabled: (target: ActivationTarget, enabled: boolean) => void
  readonly openBundle: (bundle: string) => void
  readonly locale: string
  readonly t: Translate
}) {
  const titleId = useId()
  const { title, entry } = product
  const routes = product.activations.filter(use => use.role === 'route')
  const subagents = product.activations.filter(use => use.role === 'subagent')
  const claudeCode = routes.some(use => use.bundle === CLAUDE_CODE_ROUTE_BUNDLE)
  const routeOn = routes.some(use => activations.views[activationKey(use)]?.enabled === true)
  const installed = product.activations.some(use => activations.views[activationKey(use)]?.installed === true)
  const subagentOnly = routes.length === 0 && subagents.some(use => SUBAGENT_ONLY_BUNDLES.has(use.bundle))
  const row = { product: title, state: activations, pluginsReachable, setEnabled, openBundle, t }
  return (
    <li className={css.routeCard} aria-labelledby={titleId}>
      <h4 id={titleId} className={css.product}>{title}</h4>
      <CardStatus product={product} accounts={accounts} routeOn={routeOn} installed={installed} check={check} t={t} />
      {entry === undefined || entry.status.state === 'not-installed'
        ? null
        : <QuotaLine entry={entry} accounts={accounts} checkQuota={checkQuota} locale={locale} t={t} />}
      <ul className={css.uses}>
        {routes.map(use => (
          <UseRow key={activationKey(use)} activation={use} label={t('useAsModel')} {...row}
            hint={routeHint(use, title, t)} />
        ))}
        {subagentOnly
          ? (
            <li className={css.use}>
              <span className={css.useLabel}>{t('useAsModel')}</span>
              <p className={css.hint}>{t('subagentOnly', { product: title })}</p>
            </li>
          )
          : null}
        {subagents.map(use => (
          <UseRow key={activationKey(use)} activation={use} label={t('useAsSubagent')} {...row}
            hint={t('useAsSubagentHint', { product: title })} />
        ))}
      </ul>
      {claudeCode ? <p className={css.routeChoice}>{t('routeChoice')}</p> : null}
    </li>
  )
}

/**
 * A notice for a read that failed, with its retry.
 * @param props - the notice, the retry, and localized text.
 * @returns The alert.
 */
function ReadFailure({ text, retry, t }: { readonly text: string; readonly retry: () => void; readonly t: Translate }) {
  return (
    <div className={css.failure} role="alert">
      <p className={css.error}>{text}</p>
      <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
    </div>
  )
}

/**
 * Render the Subscriptions section: its heading, a card per agent CLI with its sign-in and the switches of its uses,
 * and a notice with a retry for each read that failed.
 * @param props - Section actions, the shared state Hooks, and localized text.
 * @returns One item that closes the Models page's provider list.
 */
export function SubscriptionsSection({
  useAgentAccounts, useActivations, usePluginsReachable, useLocale, ensure, retryAccounts, retryActivations, check,
  checkQuota, setEnabled, openBundle, t,
}: SubscriptionsSectionProps) {
  const accounts = useAgentAccounts(value => value)
  const activations = useActivations(value => value)
  const pluginsReachable = usePluginsReachable(value => value)
  const locale = useLocale(state => state.active)
  const titleId = useId()
  useEffect(() => { ensure() }, [ensure])
  const waiting = (accounts.phase === 'idle' || accounts.phase === 'loading') && accounts.accounts.length === 0
  return (
    <li className={css.subscriptions} aria-labelledby={titleId}>
      <div className={css.subscriptionsHeader}>
        <h3 id={titleId} className={css.subscriptionsTitle}>{t('subscriptionsTitle')}</h3>
        <p className={css.hint}>{t('subscriptionsIntro')}</p>
      </div>
      {accounts.phase === 'failed' ? <ReadFailure text={t('loadFailed')} retry={retryAccounts} t={t} /> : null}
      {activations.phase === 'failed' ? <ReadFailure text={t('usesLoadFailed')} retry={retryActivations} t={t} /> : null}
      {waiting
        ? <CardsSkeleton label={t('loading')} listClass={css.subscriptionCards} cardClass={css.routeCard} />
        : (
          <ul className={css.subscriptionCards}>
            {productsOf(accounts.accounts, t).map(product => (
              <SubscriptionCard key={product.title} product={product} accounts={accounts} activations={activations}
                pluginsReachable={pluginsReachable} check={check} checkQuota={checkQuota} setEnabled={setEnabled}
                openBundle={openBundle} locale={locale} t={t} />
            ))}
          </ul>
        )}
    </li>
  )
}
