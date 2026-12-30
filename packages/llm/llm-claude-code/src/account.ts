/**
 * The route's registration with `ctx.agentAccounts`: a status check runs the executable, environment, and settings
 * isolation of a request, and calls a sign-in a subscription only when the route would accept it.
 */
import type { AgentAccountStatus, AgentCliStatusOutput } from '@deepseek-ai/dsh-agent-accounts'
import {
  CLAUDE_CODE_ROUTE_ACCOUNT_ID, ClaudeCodeAccount, claudeCodeExecutable, readClaudeCodeAuth, subscriptionStatus,
} from '@deepseek-ai/dsh-agent-accounts/claude-code'
import type { ResolvedConfig } from './config.ts'
import { childEnvironment, overlayEntries } from './environment.ts'
import { paidBySubscription, paysWithApiKey } from './failure.ts'

/**
 * The CLI option a request's `settingSources: []` becomes: the CLI reads no user or project settings, whose
 * `apiKeyHelper` or `env` would otherwise change the sign-in that the check reports but not the one requests use.
 */
const NO_SETTING_SOURCES = '--setting-sources='

/** The Claude Code CLI as the route's requests run it. */
export class RouteAccount extends ClaudeCodeAccount {
  protected override readonly cliOptions = [NO_SETTING_SOURCES]
  /** Claude Code reports the subscription's usage limits with each request, which the route hands on. */
  readonly quota = { kind: 'requests' } as const

  /** @param config - the route's executable, child environment, and termination grace. */
  constructor(config: ResolvedConfig) {
    super(
      CLAUDE_CODE_ROUTE_ACCOUNT_ID, () => overlayEntries(childEnvironment(config.env)), config.disposeGraceMs,
      () => config.executable ?? claudeCodeExecutable(import.meta.url),
    )
  }

  /**
   * @param output - the status command's output.
   * @returns the status by the rule the route applies to requests: `subscription` only for a sign-in it accepts.
   */
  override readStatus(output: AgentCliStatusOutput): AgentAccountStatus {
    const auth = readClaudeCodeAuth(output)
    if (auth === undefined) return { state: 'unknown' }
    if (!auth.loggedIn) return { state: 'signed-out' }
    if (paidBySubscription(auth)) return subscriptionStatus(auth.subscriptionType)
    return paysWithApiKey(auth.apiKeySource) ? { state: 'signed-in', method: 'api-key' } : { state: 'signed-in' }
  }
}
