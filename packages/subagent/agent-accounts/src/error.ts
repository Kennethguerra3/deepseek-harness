/** Machine-routable failures of the agent CLI account registry. @module */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link AgentAccountError} code:
 * - `AGENT_ACCOUNT_SIGNED_OUT` — a run of the CLI failed and the CLI reports no sign-in; the user signs in from a
 *   terminal and retries. The original failure is the error's `cause`.
 * - `AGENT_ACCOUNT_NOT_FOUND` — no CLI is registered under the requested id.
 * - `AGENT_ACCOUNT_DUPLICATE` — a registration names an id another registration already holds.
 */
export const AGENT_ACCOUNT_ERROR_CODES = [
  'AGENT_ACCOUNT_SIGNED_OUT',
  'AGENT_ACCOUNT_NOT_FOUND',
  'AGENT_ACCOUNT_DUPLICATE',
] as const

/** One code from {@link AGENT_ACCOUNT_ERROR_CODES}. */
export type AgentAccountErrorCode = typeof AGENT_ACCOUNT_ERROR_CODES[number]

/** Agent CLI account failure carrying a stable {@link AgentAccountErrorCode}. */
export class AgentAccountError extends HarnessError {
  override readonly code: AgentAccountErrorCode

  /**
   * @param message - names the CLI, the failed operation, and the safe next step.
   * @param code - the failure class consumers route on.
   * @param options - the original failure as `cause`, when this error explains one.
   */
  constructor(message: string, code: AgentAccountErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AgentAccountError'
    this.code = code
  }
}
