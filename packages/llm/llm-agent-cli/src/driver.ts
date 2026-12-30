/**
 * The contract between the model route and the program that runs one installed agent CLI. The route turns a request
 * into one {@link AgentCliRequest}; a driver starts the CLI, read-only, and reports its answer as
 * {@link AgentCliEvent}s. The four CLIs that speak the Agent Client Protocol share one driver; another CLI, such as
 * Codex, needs only its own driver.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/driver
 */

import { LlmError } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, TokenUsage } from '@deepseek-ai/dsh-llm'

/** One request to a command-line agent that answers in a local folder, read-only. */
export interface AgentCliRequest {
  /** The whole request as one text: the route's fixed instructions, the system prompt, and the conversation. */
  readonly prompt: string
  /** Absolute local folder of the Session the request belongs to; the CLI runs there. */
  readonly cwd: string
  /** Model id the CLI receives, already checked by the route; undefined for the CLI's own setting. */
  readonly model: string | undefined
  /** Cancels the request; the driver then ends the process. */
  readonly signal: AbortSignal
}

/** What a run reports, in this order: text and usage, then one finish. */
export type AgentCliEvent =
  /** A piece of the answer, as the CLI wrote it. */
  | { readonly type: 'text'; readonly text: string }
  /** Tokens of the whole run, when the CLI reports them; at most one. */
  | { readonly type: 'usage'; readonly usage: TokenUsage }
  /** The CLI finished its answer: `stop` for a complete one, `max-tokens` when its own limit cut it. */
  | { readonly type: 'finish'; readonly reason: 'stop' | 'max-tokens' }

/**
 * Runs requests through one installed CLI that only reads. Every run starts a new process with a new session of the
 * CLI. The CLI is offered none of dsh's tools, and dsh's access mode does not reach it: the driver alone keeps it
 * read-only, with a fixed launch, a refusal of every permission request, and a guard that ends a run in which the
 * CLI reports a tool that does more than read or search. dsh never reads, copies, stores, or forwards the CLI's
 * credentials, and never signs it in or out.
 */
export interface AgentCliDriver {
  /** Product name used in messages, such as `GitHub Copilot`. */
  readonly product: string
  /**
   * Start the CLI for one request.
   * @param request - what to answer, where, and with which model.
   * @returns zero or more `text` and at most one `usage`, then exactly one `finish`. The CLI process has exited when
   * the reader receives `finish`, when a read throws, and when the reader stops early. A failure rejects the next read
   * with an `LlmError` whose code is one of {@link AgentCliFailureCode} or `ABORTED`, `MISSING_CREDENTIAL`, or
   * `CONTENT_REFUSED`.
   */
  run(request: AgentCliRequest): AsyncIterable<AgentCliEvent>
}

/**
 * Failure codes of this route besides the built-in ones:
 * - `AGENT_CLI_NO_WORKSPACE` — the request names no Session with a local folder that exists; nothing was started.
 * - `AGENT_CLI_NOT_INSTALLED` — the CLI is not where the configuration points, or on Windows it is no `.exe` or
 *   `.com` file; nothing was started.
 * - `AGENT_CLI_UNSAFE_ENVIRONMENT` — dsh's environment holds a variable that would let the CLI do more than read;
 *   nothing was started.
 * - `AGENT_CLI_READ_ONLY_VIOLATION` — the CLI reported a tool that does more than read or search, or did not confirm
 *   its read-only mode; the run was ended.
 * - `AGENT_CLI_OUTPUT_LIMIT` — the answer or one protocol message passed its configured limit; the run was ended.
 * - `AGENT_CLI_FAILED` — any other failure of the CLI or of its protocol; the message holds fixed facts only.
 */
export type AgentCliFailureCode =
  | 'AGENT_CLI_NO_WORKSPACE'
  | 'AGENT_CLI_NOT_INSTALLED'
  | 'AGENT_CLI_UNSAFE_ENVIRONMENT'
  | 'AGENT_CLI_READ_ONLY_VIOLATION'
  | 'AGENT_CLI_OUTPUT_LIMIT'
  | 'AGENT_CLI_FAILED'

/**
 * A failure of this route, with one of its own codes or a built-in one.
 * @param message - what failed and what the user can do, without text the CLI wrote.
 * @param code - the failure class.
 * @param cause - the underlying failure, kept on the cause chain.
 * @returns the failure to raise.
 */
export function agentCliFailure(
  message: string, code: AgentCliFailureCode | BuiltinLlmFailureCode, cause?: unknown,
): LlmError {
  return LlmError.fromFailure({ message, code }, cause === undefined ? undefined : { cause })
}
