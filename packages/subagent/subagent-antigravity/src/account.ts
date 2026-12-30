/**
 * Antigravity sign-in status for `ctx.agentAccounts`: the CLI runs `login --status`, which
 * `@deepseek-ai/dsh-agent-accounts/antigravity` classifies. Its output names the account's email address and never
 * leaves that module.
 *
 * @module @deepseek-ai/dsh-subagent-antigravity/account
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AgentAccountStatus, AgentCliAccountProvider, AgentCliId, AgentCliStatusCommand, AgentCliStatusOutput,
} from '@deepseek-ai/dsh-agent-accounts'
import {
  ANTIGRAVITY_CONFIG_DIR_VARIABLE, ANTIGRAVITY_LOGIN_COMMAND, ANTIGRAVITY_PRODUCT, ANTIGRAVITY_STATUS_ARGS, readAntigravityStatus,
} from '@deepseek-ai/dsh-agent-accounts/antigravity'
import { AntigravityRunError } from './failure.ts'

/** One Antigravity provider's CLI, registered under its provider name with the provider's own run environment. */
export class AntigravityAccount implements AgentCliAccountProvider {
  readonly id: AgentCliId
  readonly product = ANTIGRAVITY_PRODUCT
  readonly loginCommand = ANTIGRAVITY_LOGIN_COMMAND
  readonly configDirVariable = ANTIGRAVITY_CONFIG_DIR_VARIABLE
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
