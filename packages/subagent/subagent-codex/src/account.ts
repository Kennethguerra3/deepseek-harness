/**
 * Codex sign-in status for `ctx.agentAccounts`: the package-local Codex wrapper runs `login status`, and only the
 * sign-in method it names survives. The output itself, which can quote part of an API key, never leaves this module.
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
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { codexArgv } from './run.ts'

/** Fixed read-only arguments; `login` and `logout` are never built here. */
export const CODEX_STATUS_ARGS = ['login', 'status'] as const

/** Terminal command Settings shows to a signed-out user. */
export const CODEX_LOGIN_COMMAND = 'codex login'

/** The variable that moves the Codex home folder, where its sign-in lives. */
export const CODEX_HOME_VARIABLE = 'CODEX_HOME'

/**
 * Whether the provider's effective run environment sets `CODEX_HOME` to a non-empty value. Names compare
 * case-insensitively, as Windows reads them; a deliberate lowercase twin on POSIX is implausible.
 * @param env - the provider's explicit entries, layered over the scrubbed parent environment as for a run.
 * @returns whether runs use a Codex home other than the default one.
 */
export function setsCodexHome(env: Readonly<Record<string, string>>): boolean {
  return Object.entries({ ...scrubbedParentEnv(), ...env })
    .some(([key, value]) => key.toUpperCase() === CODEX_HOME_VARIABLE && value.length > 0)
}

/**
 * Classify `codex login status`, which prints one line naming the sign-in method on stdout or stderr depending on the
 * Codex version, and exits with 0 only while signed in.
 * @param output - the command's complete output and exit code.
 * @returns `signed-in` with the ChatGPT subscription or API key method, `signed-out`, or `unknown` for any line this
 *   function does not recognize.
 */
export function readCodexStatus(output: AgentCliStatusOutput): AgentAccountStatus {
  const text = `${output.stdout}\n${output.stderr}`
  if (output.exitCode !== 0) {
    return /^Not logged in\b/mu.test(text) ? { state: 'signed-out' } : { state: 'unknown' }
  }
  if (/^Logged in using ChatGPT\b/mu.test(text)) return { state: 'signed-in', method: 'subscription' }
  if (/^Logged in using an API key\b/mu.test(text)) return { state: 'signed-in', method: 'api-key' }
  if (/^Logged in\b/mu.test(text)) return { state: 'signed-in' }
  return { state: 'unknown' }
}

/** One Codex provider's CLI, registered under its provider name with the provider's own run environment. */
export class CodexAccount implements AgentCliAccountProvider {
  readonly id: AgentCliId
  readonly product = 'Codex'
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
