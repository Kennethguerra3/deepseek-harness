/**
 * Failures of the Antigravity provider. A run failure's message holds only fixed facts, because the parent model reads
 * it; what the CLI itself reported stays on the cause chain for the Host log.
 *
 * @module @deepseek-ai/dsh-subagent-antigravity/failure
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'

/**
 * Every {@link AntigravityError} code:
 * - `ANTIGRAVITY_INVALID_TASK` — the task holds something other than text, or no text; nothing was started.
 * - `ANTIGRAVITY_RUN_FAILED` — the CLI could not be started, refused the run, or ended without an answer. Files and
 *   other systems it changed before the failure stay changed.
 */
export type AntigravityErrorCode = 'ANTIGRAVITY_INVALID_TASK' | 'ANTIGRAVITY_RUN_FAILED'

/** Failure of the Antigravity provider with a stable {@link AntigravityErrorCode}. */
export class AntigravityError extends HarnessError {
  override readonly code: AntigravityErrorCode

  /**
   * @param message - what failed, in text the parent model may read.
   * @param code - the failure class.
   * @param options - the underlying failure as `cause`.
   */
  constructor(message: string, code: AntigravityErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AntigravityError'
    this.code = code
  }
}

/** Statuses other than `SUCCESS` that the CLI documents for the end of a headless run. */
const FAILED_STATUSES = ['ERROR', 'CANCELED', 'INTERRUPTED', 'INVALID', 'WAITING', 'RUNNING'] as const

/** The fixed facts of one failed run. */
export interface AntigravityFailureFacts {
  /** What the provider was doing. */
  readonly stage: 'initialize' | 'turn' | 'teardown'
  /**
   * What went wrong: `executable-not-found` when the CLI is not installed where the configuration points,
   * `process-start` when it could not be started, `process` when it ended before its result, `product-error` when it
   * reported a status other than success, `permission-mode` when it reported permissions broader than the
   * configuration allows, `read-only` when a read-only run used a tool other than for reading, `invalid-result` when
   * a successful run held no answer, `output-limit` when one event or the collected text exceeded its configured
   * bound, `protocol` when its output was not the documented event stream, and `unknown` otherwise.
   */
  readonly category:
    | 'executable-not-found' | 'process-start' | 'process' | 'product-error' | 'permission-mode'
    | 'read-only' | 'invalid-result' | 'output-limit' | 'protocol' | 'unknown'
  /** Status the CLI reported; one it does not document is shown as `unknown`. */
  readonly status?: string | undefined
  /** How the process ended, when that was observed. */
  readonly outcome?: SubprocessOutcome | undefined
}

/** One failed run, with the facts its message is built from. */
export class AntigravityRunError extends AntigravityError {
  /** The facts without the provider prefix, as the run's diagnostic. */
  readonly diagnostic: string

  /**
   * @param facts - fixed facts of the failure.
   * @param cause - the original failure, or the text the CLI reported.
   */
  constructor(readonly facts: AntigravityFailureFacts, cause?: unknown) {
    const diagnostic = describeFailure(facts)
    super(`subagent-antigravity: ${diagnostic}`, 'ANTIGRAVITY_RUN_FAILED', { cause })
    this.name = 'AntigravityRunError'
    this.diagnostic = diagnostic
  }

  /** Whether a missing sign-in could be the reason, so asking the CLI for its status can explain the failure. */
  get signInMayExplain(): boolean {
    return this.facts.category === 'product-error' || this.facts.category === 'process'
  }
}

function describeFailure({ stage, category, status, outcome }: AntigravityFailureFacts): string {
  const fields = ['product: Antigravity', `stage: ${stage}`, `category: ${category}`]
  if (status !== undefined) fields.push(`status: ${FAILED_STATUSES.find(known => known === status) ?? 'unknown'}`)
  const exit = [['exit code', outcome?.exitCode], ['signal', outcome?.signal]] as const
  for (const [label, value] of exit) {
    if (value !== null && value !== undefined) fields.push(`${label}: ${value}`)
  }
  return `Product subagent failure (${fields.join('; ')})`
}
