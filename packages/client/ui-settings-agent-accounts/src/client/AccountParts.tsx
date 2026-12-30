/**
 * Pieces the agent accounts page and the Subscriptions section share: the sign-in method and a switch's outcome in
 * words, whether a model route registered an entry, what a status shows, the state line, the sign-in command, and the
 * loading placeholders.
 */
import {
  Button, CommandText, IconCheckOutlineRegular, IconCopyOutlineRegular, useClipboardCopy, type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AgentAccountEntry, AgentAccountMethod, AgentAccountStatus } from '@deepseek-ai/dsh-agent-accounts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { SwitchOutcome } from './activation-controller.ts'
import type { AgentAccountsLocaleKey } from './locales.ts'
import css from './AgentAccountsSection.module.css'

/** The page's and the section's translator. */
export type Translate = PropsLocale<'settings.agentAccounts'>['t']

/** What a switch left to say, as the key of its words; each takes the switched product as `{product}`. */
export const OUTCOME_TEXT = {
  'failed': 'switchFailed',
  'restart': 'switchRestart',
  'restart-then-switch': 'switchRestartThenSwitch',
  'overridden': 'switchOverridden',
} as const satisfies Record<SwitchOutcome, AgentAccountsLocaleKey>

/**
 * What a switch left to say, as a status line that reads as an error only when the switch failed.
 * @param props.outcome - the outcome.
 * @param props.product - the switched product's name.
 * @param props.t - the translator.
 * @returns the notice.
 */
export function OutcomeNotice({ outcome, product, t }: {
  readonly outcome: SwitchOutcome
  readonly product: string
  readonly t: Translate
}) {
  return <p className={outcome === 'failed' ? css.error : css.hint} role="status">{t(OUTCOME_TEXT[outcome], { product })}</p>
}

/**
 * Name how a signed-in CLI signed in.
 * @param status - the signed-in status.
 * @param t - the translator.
 * @returns the method, with the plan when the CLI reports one.
 */
export function methodText(status: Extract<AgentAccountStatus, { state: 'signed-in' }>, t: Translate): string {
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

/**
 * What one status shows: its dot, its state label, its method (absent when there is none to name), its guidance, and
 * whether the sign-in command follows.
 */
export interface StatusView {
  readonly dot: StateDotState
  readonly state: string
  readonly method: string | undefined
  readonly hint: string | undefined
  readonly command: boolean
}

/** The guidance for a sign-in, which only a subscription goes without: the route refuses every other method. */
function routeMethodHint(method: AgentAccountMethod | undefined, t: Translate): string | undefined {
  switch (method) {
    case 'subscription':
      return undefined
    case 'api-key':
      return t('routeApiKeyHint')
    case undefined:
      return t('routeOtherMethodHint')
    /* v8 ignore next -- the Host sends only the two classified methods. */
    default: return assertNever(method)
  }
}

/**
 * What a status shows when it only says whether the CLI is installed; every view shares it.
 * @param state - the state.
 * @param t - the translator.
 * @returns the view; an installed CLI also names its sign-in command.
 */
export function installationView(state: 'not-installed' | 'unverifiable', t: Translate): StatusView {
  return state === 'not-installed'
    ? { dot: 'idle', state: t('notInstalled'), method: undefined, hint: t('notInstalledHint'), command: false }
    : { dot: 'idle', state: t('unverifiable'), method: undefined, hint: t('unverifiableHint'), command: true }
}

/**
 * What the Claude Code model route's status shows, on its card and on the agent accounts page.
 * @param status - the route's status; undefined while the Host has not listed its CLI.
 * @param t - the translator.
 * @returns the view, in terms of the route rather than of subagent runs.
 */
export function routeStatusView(status: AgentAccountStatus | undefined, t: Translate): StatusView {
  switch (status?.state) {
    case 'signed-in': {
      const hint = routeMethodHint(status.method, t)
      return {
        dot: hint === undefined ? 'done' : 'warning', state: t('signedIn'), method: methodText(status, t), hint,
        command: hint !== undefined,
      }
    }
    case 'signed-out':
      return { dot: 'error', state: t('signedOut'), method: undefined, hint: t('routeSignInHint'), command: true }
    case 'not-installed':
    case 'unverifiable':
      return installationView(status.state, t)
    // The route registers its CLI as it loads: until the list has it, nothing more can be said than this.
    case 'unknown':
    case undefined:
      return { dot: 'warning', state: t('routeUnknown'), method: undefined, hint: t('routeUnknownHint'), command: false }
    /* v8 ignore next -- the Host sends only the five status states. */
    default: return assertNever(status)
  }
}

/** The guidance of a missing sign-in and of an unknown state, which depends on what the CLI's entry stands for. */
export interface StatusHints {
  readonly signedOut: AgentAccountsLocaleKey
  readonly unknown: AgentAccountsLocaleKey
}

/** The guidance of a CLI apart from any one use of it, as a catalog entry reports it while no plugin runs the CLI. */
export const CLI_STATUS_HINTS: StatusHints = { signedOut: 'cliSignInHint', unknown: 'routeUnknownHint' }

/**
 * Whether a model route registered the entry: a route registers its CLI under its plugin name, which is the row that the
 * catalog's activation of that route turns on.
 * @param entry - the listed CLI.
 * @returns true for the entry of a model route, such as Codex's or GitHub Copilot's.
 */
export function isRouteEntry(entry: AgentAccountEntry): boolean {
  return entry.activations?.some(use => use.role === 'route' && use.row === entry.id) === true
}

/**
 * What the status of a model route other than Claude Code's shows: a CLI's status apart from any one use, except that a
 * sign-in other than a subscription warns that the route won't run and names the command that signs in.
 * @param entry - the route's entry.
 * @param t - the translator.
 * @returns the view.
 */
export function routeEntryStatusView(entry: AgentAccountEntry, t: Translate): StatusView {
  const { status } = entry
  if (status.state !== 'signed-in' || status.method === 'subscription') return statusView(status, CLI_STATUS_HINTS, t)
  return {
    dot: 'warning', state: t('signedIn'), method: methodText(status, t),
    hint: t('routeNotSubscriptionHint', { product: entry.product }), command: true,
  }
}

/**
 * What the status of a CLI shows outside the Claude Code model route.
 * @param status - the status.
 * @param hints - the guidance of a missing sign-in and of an unknown state.
 * @param t - the translator.
 * @returns the view.
 */
export function statusView(status: AgentAccountStatus, hints: StatusHints, t: Translate): StatusView {
  switch (status.state) {
    case 'signed-in':
      return {
        dot: 'done', state: t('signedIn'), method: methodText(status, t),
        hint: status.method === 'api-key' ? t('apiKeyHint') : undefined, command: false,
      }
    case 'signed-out':
      return { dot: 'error', state: t('signedOut'), method: t('methodNone'), hint: t(hints.signedOut), command: true }
    case 'not-installed':
    case 'unverifiable':
      return installationView(status.state, t)
    case 'unknown':
      return { dot: 'warning', state: t('unknown'), method: undefined, hint: t(hints.unknown), command: false }
    /* v8 ignore next -- the Host sends only the five status states. */
    default: return assertNever(status)
  }
}

/**
 * The one line that says whether a CLI is installed and signed in, such as `Installed · Signed in · Subscription (max)`.
 * @param status - the status; undefined while the Host has not listed the CLI.
 * @param view - what the status shows.
 * @param t - the translator.
 * @returns the line; a status that does not say whether the CLI is installed returns the view's state alone.
 */
export function stateLine(status: AgentAccountStatus | undefined, view: StatusView, t: Translate): string {
  const installed = t('installed')
  switch (status?.state) {
    case 'signed-in':
      return t('stateLine', { installed, signIn: t('routeState', { state: view.state, method: methodText(status, t) }) })
    case 'signed-out':
      return t('stateLine', { installed, signIn: view.state })
    case 'unverifiable':
      return t('stateLine', { installed, signIn: t('signInUnverifiable') })
    case 'not-installed':
    case 'unknown':
    case undefined:
      return view.state
    /* v8 ignore next -- the Host sends only the five status states. */
    default: return assertNever(status)
  }
}

/**
 * The command that signs a CLI in, with a button that copies it.
 * @param props.command - the command, run by the person in a terminal; dsh never runs it.
 * @param props.product - the CLI's name in the accessible labels.
 * @param props.t - the translator.
 * @returns the command row.
 */
export function LoginCommand({ command, product, t }: {
  readonly command: string
  readonly product: string
  readonly t: Translate
}) {
  const { copied, onCopy } = useClipboardCopy(command)
  return (
    <div className={css.commandRow}>
      <CommandText text={command} label={t('commandLabel', { product })} className={css.command} />
      <Button variant="ghost" size="sm" onClick={onCopy} aria-label={t('copyCommandLabel', { product })}
        icon={copied ? <IconCheckOutlineRegular size={16} /> : <IconCopyOutlineRegular size={16} />}>
        <span aria-live="polite">{copied ? t('copied') : t('copyCommand')}</span>
      </Button>
    </div>
  )
}

/**
 * Placeholder cards while the first read is pending.
 * @param props.label - the busy list's accessible name.
 * @param props.listClass - the list's class, so the placeholders keep the real list's gaps.
 * @param props.cardClass - each placeholder's class, so it keeps the real card's geometry.
 * @returns two placeholder cards marked busy for assistive technology.
 */
export function CardsSkeleton({ label, listClass, cardClass }: {
  readonly label: string
  readonly listClass: string | undefined
  readonly cardClass: string | undefined
}) {
  return (
    <ul className={listClass} role="status" aria-label={label} aria-busy="true">
      {[0, 1].map(index => (
        <li key={index} className={cardClass} aria-hidden="true">
          <span className={`${css.skeletonBar} ${css.skeletonTitle} ${css.skeletonFill}`} />
          <span className={`${css.skeletonBar} ${css.skeletonLine} ${css.skeletonFill}`} />
        </li>
      ))}
    </ul>
  )
}
