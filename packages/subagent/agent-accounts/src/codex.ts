/**
 * Codex sign-in status for `ctx.agentAccounts`, shared by the Codex subagent provider and the catalog of known agent
 * CLIs: `login status` prints one line naming the sign-in method, and only that method survives. The output itself,
 * which can quote part of an API key, never leaves this module.
 *
 * @module @deepseek-ai/dsh-agent-accounts/codex
 */

import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { AgentAccountStatus, AgentCliStatusOutput } from './types.ts'

/** The product name Settings shows, which the catalog candidate and the provider share. */
export const CODEX_PRODUCT = 'Codex'

/** Fixed read-only arguments; `login` and `logout` are never built here. */
export const CODEX_STATUS_ARGS = ['login', 'status'] as const

/** Terminal command Settings shows to a signed-out user. */
export const CODEX_LOGIN_COMMAND = 'codex login'

/** The variable that moves the Codex home folder, where its sign-in lives. */
export const CODEX_HOME_VARIABLE = 'CODEX_HOME'

/**
 * Whether the effective run environment sets `CODEX_HOME` to a non-empty value. Names compare case-insensitively, as
 * Windows reads them; a deliberate lowercase twin on POSIX is implausible.
 * @param env - explicit entries, layered over the scrubbed parent environment as for a run.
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
