/**
 * The driver of the Codex route. Each request first checks with `codex login status` that Codex is signed in with
 * ChatGPT, then starts the package-local `codex app-server` through `@deepseek-ai/dsh-subagent-codex/run` with the
 * wire's `read-only` mode, and hands the answer text out while Codex writes it.
 *
 * @module @deepseek-ai/dsh-llm-codex/driver
 */

import { CODEX_PRODUCT } from '@deepseek-ai/dsh-agent-accounts/codex'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { LlmError } from '@deepseek-ai/dsh-llm'
import { agentCliFailure, type AgentCliDriver, type AgentCliEvent, type AgentCliRequest } from '@deepseek-ai/dsh-llm-agent-cli'
import type { SubagentResult, SubagentRun } from '@deepseek-ai/dsh-subagent'
import {
  codexFailureFacts, startCodexRun, type CodexFailureFacts, type CodexReadOnlyBreach,
} from '@deepseek-ai/dsh-subagent-codex/run'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { AnswerStream } from './answer.ts'
import { requireChatGptSignIn } from './sign-in.ts'

/** Everything the driver needs besides the request. */
export interface CodexDriverOptions {
  /** Configured environment entries, layered over the credential-scrubbed parent environment. */
  readonly env: Readonly<Record<string, string>>
  /** Grace in milliseconds between the termination tiers of a Codex process. */
  readonly disposeGraceMs: number
  /** Time in milliseconds that `codex login status` has to report the sign-in. */
  readonly statusTimeoutMs: number
  /** Most answer text kept for one request, in UTF-16 code units; a request that exceeds it fails. */
  readonly maxOutputLength: number
  /** The service that starts every Codex process. */
  readonly subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Aborts every request when the route unloads. */
  readonly lifetime: AbortSignal
  /** Where a process that could not be closed is reported; the text holds fixed facts only. */
  readonly warn: (message: string) => void
}

/** The failure text of a step that the route does not allow; Codex reports a step as it starts it. */
function started(step: string): string {
  return `started ${step}, which this read-only route does not allow, so dsh ended the run. Check the folder for changes: `
    + 'the step may already have run.'
}

/** What happened in a run that broke its read-only mode, after the product name. */
const BREACHES: Readonly<Record<CodexReadOnlyBreach, string>> = {
  'unconfirmed-sandbox': 'did not confirm its read-only sandbox and approval policy, so dsh ended it before sending the request.',
  'approval-request': 'asked for approval to run a command or change files. dsh refused it before it ran and ended the run.',
  'file-change': started('a file change'),
  'mcp-tool': started('an MCP tool call'),
  'dynamic-tool': started('a dynamic tool call'),
  subagent: started('a subagent'),
  'web-search': started('a web search'),
  'image-generation': started('an image generation'),
}

/** Fixed facts of a failure for its message, never text that Codex wrote. */
function factsText(facts: CodexFailureFacts): string {
  const fields = [`stage: ${facts.stage}`, `category: ${facts.category}`]
  if (facts.httpStatus !== undefined) fields.push(`HTTP status: ${facts.httpStatus}`)
  if (typeof facts.outcome?.exitCode === 'number') fields.push(`exit code: ${facts.outcome.exitCode}`)
  return fields.join('; ')
}

/** A run that was published, and the closing of its process, started at most once. */
interface StartedRun {
  readonly run: SubagentRun
  readonly close: () => Promise<void>
}

/** Runs requests through Codex, read-only, on the user's ChatGPT plan. */
export class CodexDriver implements AgentCliDriver {
  readonly product = CODEX_PRODUCT
  private readonly pending = new Set<Promise<void>>()

  /** @param options - the configuration and the services the driver runs with. */
  constructor(private readonly options: CodexDriverOptions) {}

  /**
   * Check the sign-in, then start Codex for one request.
   * @param request - what to answer, where, and with which model.
   * @returns the answer text as Codex writes it, then one finish once every process of the request has exited.
   */
  async* run(request: AgentCliRequest): AsyncGenerator<AgentCliEvent, void> {
    const signal = AbortSignal.any([request.signal, this.options.lifetime])
    const answer = new AnswerStream(this.options.maxOutputLength)
    const reports: Error[] = []
    const starting = this.start(request, signal, answer, reports)
    // Tracked before any process starts, so that unloading the route also waits for a sign-in check or an app-server
    // handshake in progress. A start that fails has ended its processes before it rejects.
    this.track(starting.then(({ run, close }) => run.result.then(close, close), () => undefined))
    const { run, close } = await starting
    try {
      for await (const text of answer) yield { type: 'text', text }
      if (answer.exceeded()) {
        throw agentCliFailure(
          `${this.product} wrote more than this route accepts, so dsh ended the run. Raise \`maxOutputLength\` in the settings `
          + 'of this model route if the answer is expected to be that long.',
          'AGENT_CLI_OUTPUT_LIMIT',
        )
      }
      const result = await run.result
      // A failure reported before the process exits still fails the request, so the finish waits for the exit.
      await close()
      const failure = this.failure(result, reports)
      if (failure !== undefined) throw failure
      yield { type: 'finish', reason: 'stop' }
    } finally {
      // A reader that stops early, or an answer over the limit, ends the run here.
      await close()
    }
  }

  /**
   * Wait until every process this driver started has exited or failed to close, including a sign-in check or a start
   * still in progress.
   * @returns once no request is left.
   */
  async quiesce(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending)
  }

  private track(work: Promise<void>): void {
    const tracked: Promise<void> = work.finally(() => { this.pending.delete(tracked) })
    this.pending.add(tracked)
  }

  private async start(
    request: AgentCliRequest, signal: AbortSignal, answer: AnswerStream, reports: Error[],
  ): Promise<StartedRun> {
    const { env, disposeGraceMs, subprocess } = this.options
    await requireChatGptSignIn(subprocess, {
      cwd: request.cwd, env, graceMs: disposeGraceMs, timeoutMs: this.options.statusTimeoutMs, signal,
    })
    let run: SubagentRun
    try {
      run = await startCodexRun({ prompt: [{ type: 'text', text: request.prompt }], signal }, {
        cwd: request.cwd,
        ...request.model === undefined ? {} : { model: request.model },
        permissionMode: 'read-only',
        env: { ...env },
        disposeGraceMs,
        spawn: spec => subprocess.spawn(spec),
        onError: (error) => { reports.push(error) },
        onAnswerText: (text) => { answer.write(text) },
      })
    } catch (error: unknown) {
      throw this.startFailure(error, signal)
    }
    const end = (): void => { answer.close() }
    void run.result.then(end, end)
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => (closing ??= run.dispose().catch((error: unknown) => {
      // The teardown failure names fixed facts only; its cause can quote Codex and stays unread.
      this.options.warn(`llm-codex: a ${this.product} process could not be closed: ${errorMessage(error)}`)
    }))
    return { run, close }
  }

  private startFailure(error: unknown, signal: AbortSignal): LlmError {
    if (signal.aborted) return agentCliFailure(`The ${this.product} request was cancelled`, 'ABORTED', error)
    if (error instanceof AggregateError) {
      this.options.warn(`llm-codex: a ${this.product} process that failed to start could not be closed: ${errorMessage(error)}`)
    }
    const facts = codexFailureFacts(error)
    /* v8 ignore next -- the task text is never empty, so once the signal is ruled out every start failure is a product failure. */
    if (facts === undefined) return agentCliFailure(`${this.product} could not be started`, 'AGENT_CLI_FAILED', error)
    return this.classified(facts, error) ?? agentCliFailure(
      `${this.product} could not be started (${factsText(facts)})`, 'AGENT_CLI_FAILED', error,
    )
  }

  /** The failure of a published run, or undefined when its answer stands. */
  private failure(result: SubagentResult, reports: readonly Error[]): LlmError | undefined {
    switch (result.stopReason) {
      case 'completed':
        return undefined
      case 'aborted':
        // Only the request's signal and the route's unloading cancel a run before its result settles.
        return agentCliFailure(`The ${this.product} request was cancelled`, 'ABORTED')
      case 'max-tokens':
        return agentCliFailure(
          `The conversation does not fit in the context window of the ${this.product} model. Start a new Session, or `
          + 'choose another model for this one.',
          'CONTEXT_WINDOW_EXCEEDED',
        )
      default:
        return this.runFailure(reports[0])
    }
  }

  /** The failure of a run that ended with an error; the report stays on the cause chain for the Host log only. */
  private runFailure(report: Error | undefined): LlmError {
    const facts = codexFailureFacts(report)
    /* v8 ignore next -- the run reports every failure it flattens into its result as a product failure. */
    if (facts === undefined) return agentCliFailure(`${this.product} ended without an answer`, 'AGENT_CLI_FAILED', report)
    return this.classified(facts, report) ?? agentCliFailure(
      `${this.product} failed (${factsText(facts)})`, 'AGENT_CLI_FAILED', report,
    )
  }

  /** The failure of a broken read-only mode or a usage limit; undefined for every other failure. */
  private classified(facts: CodexFailureFacts, cause: unknown): LlmError | undefined {
    if (facts.breach !== undefined) {
      return agentCliFailure(`${this.product} ${BREACHES[facts.breach]}`, 'AGENT_CLI_READ_ONLY_VIOLATION', cause)
    }
    if (facts.category !== 'limit') return undefined
    return agentCliFailure(
      `${this.product} reached a usage limit of your ChatGPT plan. Wait until it resets, or choose another model.`,
      'QUOTA',
      cause,
    )
  }
}
