/**
 * What `ctx.agentAccounts` can learn about each CLI without signing in: none has a command for that which dsh may run,
 * so `--version` shows only that the CLI is installed and starts.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/account
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {
  AgentAccountStatus, AgentCliAccountProvider, AgentCliId, AgentCliStatusCommand, AgentCliStatusOutput,
} from '@deepseek-ai/dsh-agent-accounts'
import { ACP_AGENTS, type AcpAgentDefinition, type AcpAgentName } from './catalog.ts'
import type { AcpAgentErrorCode } from './failure.ts'

const NOT_INSTALLED: AcpAgentErrorCode = 'ACP_AGENT_NOT_INSTALLED'

/** What a provider hands over about its CLI. */
export interface AcpAgentAccountOptions {
  readonly providerName: string
  readonly agent: AcpAgentName
  /** The provider's explicit environment entries, before the fixed ones. */
  readonly configuredEnv: Readonly<Record<string, string>>
  /** The complete environment entries of a run. */
  readonly env: Readonly<Record<string, string>>
  readonly graceMs: number
  /** The provider's own lookup, so a check asks the program a run would start. */
  readonly locate: (signal: AbortSignal) => Promise<string>
}

/** One provider's CLI, registered under the provider name. */
export class AcpAgentAccount implements AgentCliAccountProvider {
  readonly id: AgentCliId
  readonly product: string
  readonly loginCommand: string
  readonly configDirVariable: string
  readonly customConfigDir: boolean
  private readonly definition: AcpAgentDefinition

  /** @param options - the provider's name, CLI, environment, grace, and lookup. */
  constructor(private readonly options: AcpAgentAccountOptions) {
    this.definition = ACP_AGENTS[options.agent]
    this.id = brandString<AgentCliId>(options.providerName)
    this.product = this.definition.product
    this.loginCommand = this.definition.loginCommand
    this.configDirVariable = this.definition.configDirVariable
    this.customConfigDir = options.configuredEnv[this.definition.configDirVariable] !== undefined
  }

  /**
   * @param signal - ends the lookup of the CLI.
   * @returns the fixed status command with the environment of a run, or undefined when the CLI is not installed.
   */
  async statusCommand(signal: AbortSignal): Promise<AgentCliStatusCommand | undefined> {
    const { locate, env, graceMs } = this.options
    try {
      return { argv: [await locate(signal), ...this.definition.statusArgs], env, graceMs }
    } catch (error: unknown) {
      // Each entry of this package is bundled on its own, so the lookup can throw another copy of AcpAgentError: the shared
      // HarnessError and the code identify the failure across those copies.
      if (error instanceof HarnessError && error.code === NOT_INSTALLED) return undefined
      throw error
    }
  }

  /**
   * @param output - the version command's outcome.
   * @returns `unverifiable` for a CLI that answered, or `unknown`.
   */
  readStatus(output: AgentCliStatusOutput): AgentAccountStatus {
    return output.exitCode === 0 ? { state: 'unverifiable' } : { state: 'unknown' }
  }
}
