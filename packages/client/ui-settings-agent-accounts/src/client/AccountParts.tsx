/**
 * Pieces the agent accounts page and the Claude Code route card share: the sign-in method and a switch's outcome in
 * words, what the route's status shows, and the sign-in command.
 */
import {
  Button, CommandText, IconCheckOutlineRegular, IconCopyOutlineRegular, useClipboardCopy, type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AgentAccountMethod, AgentAccountStatus } from '@deepseek-ai/dsh-agent-accounts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { RouteSwitchOutcome } from './claude-code-route-controller.ts'
import type { AgentAccountsLocaleKey } from './locales.ts'
import css from './AgentAccountsSection.module.css'

/** The page's and the card's translator. */
export type Translate = PropsLocale<'settings.agentAccounts'>['t']

/** What a switch of the Claude Code model route left to say, as the key of its words. */
export const OUTCOME_TEXT = {
  failed: 'routeSwitchFailed',
  restart: 'routeRestart',
  overridden: 'routeOverridden',
} as const satisfies Record<RouteSwitchOutcome, AgentAccountsLocaleKey>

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
 * What a status shows when it only says whether the CLI is installed; the route and the subagents share it.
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
