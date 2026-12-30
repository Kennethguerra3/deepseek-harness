/**
 * Failures before a CLI starts. What happens inside a run is reported by `@deepseek-ai/dsh-subagent-acp/run`.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/failure
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link AcpAgentError} code:
 * - `ACP_AGENT_NOT_INSTALLED` — the CLI is not where the configuration points; nothing was started.
 * - `ACP_AGENT_LOOKUP_FAILED` — the lookup itself failed; nothing was started, and the reason is the `cause`.
 * - `ACP_AGENT_NOT_EXECUTABLE` — on Windows, `executable` names a file that is neither `.exe` nor `.com`; nothing was
 *   started.
 * - `ACP_AGENT_UNSAFE_ENVIRONMENT` — dsh's own environment holds a variable that widens what the CLI may do and that a
 *   run would inherit; nothing was started, and the variable was left as it is.
 */
export type AcpAgentErrorCode =
  | 'ACP_AGENT_NOT_INSTALLED'
  | 'ACP_AGENT_LOOKUP_FAILED'
  | 'ACP_AGENT_NOT_EXECUTABLE'
  | 'ACP_AGENT_UNSAFE_ENVIRONMENT'

/** Failure of an ACP agent provider with a stable {@link AcpAgentErrorCode}. */
export class AcpAgentError extends HarnessError {
  override readonly code: AcpAgentErrorCode

  /**
   * @param message - what failed, in text the parent model may read.
   * @param code - the failure class.
   * @param options - the underlying failure as `cause`.
   */
  constructor(message: string, code: AcpAgentErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AcpAgentError'
    this.code = code
  }
}
