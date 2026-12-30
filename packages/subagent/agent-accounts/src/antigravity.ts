/**
 * Antigravity sign-in status for `ctx.agentAccounts`, shared by the Antigravity subagent provider and the catalog of
 * known agent CLIs: `login --status` reports and exits without opening a sign-in. Its output names the account's email
 * address and never leaves this module. `usage` prints the account's quota rows, of which only numbers leave it.
 *
 * @module @deepseek-ai/dsh-agent-accounts/antigravity
 */

import { stripVTControlCharacters } from 'node:util'
import { AgentAccountError } from './error.ts'
import type { AgentAccountStatus, AgentCliStatusOutput, AgentQuotaWindow } from './types.ts'

/** The product name Settings shows, which the catalog candidate and the provider share. */
export const ANTIGRAVITY_PRODUCT = 'Antigravity'

/** Fixed read-only arguments. Without `--status` the same command starts a sign-in, so the two are never separated. */
export const ANTIGRAVITY_STATUS_ARGS = ['login', '--status'] as const

/** Terminal command Settings shows to a signed-out user. */
export const ANTIGRAVITY_LOGIN_COMMAND = 'agy login'

/** The CLI keeps its settings in the home folder and has no variable of its own for them. */
export const ANTIGRAVITY_CONFIG_DIR_VARIABLE = 'HOME'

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

/**
 * Fixed read-only arguments that print the account's quota, one row per limit; Antigravity CLI 1.5.22 added them. They
 * report nothing after a sign-in with a Gemini API key.
 */
export const ANTIGRAVITY_USAGE_ARGS = ['usage'] as const

/** The most rows one reading keeps; a quota table has a few. */
const MAX_QUOTA_ROWS = 16

/** A percentage that is not the tail of a longer number, such as `42%` or `42.5 %`. */
const PERCENTAGE = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s?%/gu

/** A word that makes a row's percentage the share used rather than the share left, such as `Usage: 85%`. */
const SHARE_USED = /\b(?:used|usage|consumed|utilization)\b/iu

/**
 * Read `agy usage`. Its documentation says each row shows the model group, the limit, how much is left as a percentage
 * or a count, and when it resets, and shows no sample of the format. So this reads only a row with exactly one
 * percentage and none of the words `used`, `usage`, `consumed`, or `utilization`, takes that percentage as the share
 * left, and keeps nothing else of the row: no model group, no reset time, and no account text.
 * @param output - the command's complete output and exit code.
 * @param observedAt - when the command finished, in milliseconds since the epoch.
 * @returns one window of an unnamed period per recognized row; empty when the command failed or no row is recognized.
 */
export function readAntigravityQuota(output: AgentCliStatusOutput, observedAt: number): AgentQuotaWindow[] {
  if (output.exitCode !== 0) return []
  const windows = stripVTControlCharacters(output.stdout).split(/\r?\n/u).flatMap((line): AgentQuotaWindow[] => {
    const [left, ...others] = [...line.matchAll(PERCENTAGE)].map(match => Number(match[1]))
    if (left === undefined || others.length > 0 || left > 100 || SHARE_USED.test(line)) return []
    return [{ window: 'other', used: (100 - left) / 100, state: left === 0 ? 'reached' : 'ok', observedAt }]
  })
  return windows.slice(0, MAX_QUOTA_ROWS)
}

/**
 * The failure of the usage command's lookup when Antigravity is installed on Windows only as a script, such as
 * `agy.cmd`, which dsh does not run: `agy usage` needs `agy.exe` or `agy.com`. The registry logs only its code.
 * @returns the error the registry logs by its code.
 */
export function antigravityScriptOnly(): AgentAccountError {
  return new AgentAccountError(
    'agentAccounts: Antigravity is installed only as a script; `agy usage` runs only from agy.exe or agy.com.',
    'AGENT_ACCOUNT_SCRIPT_ONLY',
  )
}
