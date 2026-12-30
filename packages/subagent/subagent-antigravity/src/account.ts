/**
 * Antigravity sign-in status for `ctx.agentAccounts`: the CLI runs `login --status`, which reports and exits without
 * opening a sign-in. Its output names the account's email address and never leaves this module.
 *
 * @module @deepseek-ai/dsh-subagent-antigravity/account
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AgentAccountStatus, AgentCliAccountProvider, AgentCliId, AgentCliStatusCommand, AgentCliStatusOutput,
} from '@deepseek-ai/dsh-agent-accounts'
import { AntigravityRunError } from './failure.ts'

/** Fixed read-only arguments. Without `--status` the same command starts a sign-in, so the two are never separated. */
export const ANTIGRAVITY_STATUS_ARGS = ['login', '--status'] as const

/** Terminal command Settings shows to a signed-out user. */
export const ANTIGRAVITY_LOGIN_COMMAND = 'agy login'

/**
 * Classify `agy login --status`, which exits with 0 while signed in and 1 otherwise.
 * @param output - the command's complete output and exit code.
 * @returns `signed-in` by subscription for a Google account, whose plan covers the CLI's requests; `signed-in` without
 *   a method for any other sign-in it names; `signed-out`; or `unknown` for output this function does not recognize.
 */
export function readAntigravityStatus(output: AgentCliStatusOutput): AgentAccountStatus {
  const text = `${output.stdout}\n${output.stderr}`
  if (output.exitCode === 1 && /\bnot signed in\b/iu.test(text)) return { state: 'signed-out' }
  if (output.exitCode !== 0 || !/^Signed in\b/mu.test(text)) return { state: 'unknown' }
  return /^Signed in as .*\(Google OAuth\)\.?\s*$/mu.test(text)
    ? { state: 'signed-in', method: 'subscription' }
    : { state: 'signed-in' }
}

/** One Antigravity provider's CLI, registered under its provider name with the provider's own run environment. */
export class AntigravityAccount implements AgentCliAccountProvider {
  readonly id: AgentCliId
  readonly product = 'Antigravity'
  readonly loginCommand = ANTIGRAVITY_LOGIN_COMMAND
  /** The CLI keeps its settings in the home folder and has no variable of its own for them. */
  readonly configDirVariable = 'HOME'
  /** The sign-in lives in the operating system's credential store, so no run environment moves it to another folder. */
  readonly customConfigDir = false

  /**
   * @param providerName - the subagent provider name.
   * @param locate - the provider's own lookup of the CLI, so a check asks the program a run would start.
   * @param env - the provider's explicit run environment entries.
   * @param graceMs - the provider's termination grace.
   */
  constructor(
    providerName: string,
    private readonly locate: (signal: AbortSignal) => Promise<string>,
    private readonly env: Readonly<Record<string, string>>,
    private readonly graceMs: number,
  ) {
    this.id = brandString<AgentCliId>(providerName)
  }

  /**
   * @param signal - ends the lookup of the CLI.
   * @returns `agy login --status` with the provider's environment, or undefined when the CLI is not installed.
   */
  async statusCommand(signal: AbortSignal): Promise<AgentCliStatusCommand | undefined> {
    let executable: string
    try {
      executable = await this.locate(signal)
    } catch (error: unknown) {
      if (error instanceof AntigravityRunError && error.facts.category === 'executable-not-found') return undefined
      throw error
    }
    return { argv: [executable, ...ANTIGRAVITY_STATUS_ARGS], env: this.env, graceMs: this.graceMs }
  }

  /**
   * @param output - the status command's output.
   * @returns the classified status.
   */
  readStatus(output: AgentCliStatusOutput): AgentAccountStatus {
    return readAntigravityStatus(output)
  }
}
