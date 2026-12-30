/**
 * Codex sign-in status for `ctx.agentAccounts`: the package-local Codex wrapper runs `login status`, which
 * `@deepseek-ai/dsh-agent-accounts/codex` classifies. The output itself, which can quote part of an API key, never
 * leaves that module.
 *
 * @module @deepseek-ai/dsh-subagent-codex/account
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AgentAccountStatus,
  AgentCliAccountProvider,
  AgentCliId,
  AgentCliStatusCommand,
  AgentCliStatusOutput,
} from '@deepseek-ai/dsh-agent-accounts'
import {
  CODEX_HOME_VARIABLE, CODEX_LOGIN_COMMAND, CODEX_PRODUCT, CODEX_STATUS_ARGS, readCodexStatus, setsCodexHome,
} from '@deepseek-ai/dsh-agent-accounts/codex'
import { codexArgv } from './run.ts'

/** One Codex provider's CLI, registered under its provider name with the provider's own run environment. */
export class CodexAccount implements AgentCliAccountProvider {
  readonly id: AgentCliId
  readonly product = CODEX_PRODUCT
  readonly loginCommand = CODEX_LOGIN_COMMAND
  readonly configDirVariable = CODEX_HOME_VARIABLE
  readonly customConfigDir: boolean

  /**
   * @param providerName - the subagent provider name.
   * @param env - the provider's explicit run environment entries.
   * @param graceMs - the provider's termination grace.
   */
  constructor(
    providerName: string,
    private readonly env: Readonly<Record<string, string>>,
    private readonly graceMs: number,
  ) {
    this.id = brandString<AgentCliId>(providerName)
    this.customConfigDir = setsCodexHome(env)
  }

  /** @returns `codex login status` through the package-local wrapper with the provider's environment. */
  statusCommand(): AgentCliStatusCommand {
    return { argv: codexArgv(CODEX_STATUS_ARGS), env: this.env, graceMs: this.graceMs }
  }

  /**
   * @param output - the status command's output.
   * @returns the classified status.
   */
  readStatus(output: AgentCliStatusOutput): AgentAccountStatus {
    return readCodexStatus(output)
  }
}
