/**
 * The driver of the CLIs that speak the Agent Client Protocol. It starts each one with the command line, environment,
 * permission answer, and guard that `@deepseek-ai/dsh-subagent-acp-agents/catalog` fixes for its read-only subagent,
 * and hands the answer text out while the CLI writes it.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/acp-driver
 */

import { errorMessage } from '@deepseek-ai/dsh-error'
import { isHarnessError, type LlmError } from '@deepseek-ai/dsh-llm'
import type { SubagentResult } from '@deepseek-ai/dsh-subagent'
import {
  acpFailureFacts, streamAcpRun, type AcpFailureFacts, type AcpStreamingRun,
} from '@deepseek-ai/dsh-subagent-acp/run'
import {
  READ_ONLY_PERMISSION, readOnlyGuard, unsafeVariable, type AcpAgentDefinition, type AcpAgentLimits,
} from '@deepseek-ai/dsh-subagent-acp-agents/catalog'
import { locateAgent } from '@deepseek-ai/dsh-subagent-acp-agents/executable'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { agentCliFailure, type AgentCliDriver, type AgentCliEvent, type AgentCliRequest } from './driver.ts'

/** Everything one ACP driver needs besides the request. */
export interface AcpDriverOptions {
  /** The CLI's catalog entry. */
  readonly agent: AcpAgentDefinition
  /** Configured path or name of the CLI; undefined for its usual name. */
  readonly executable: string | undefined
  /** Configured environment entries, already checked against the catalog entry; the fixed ones win over them. */
  readonly env: Readonly<Record<string, string>>
  /** Output limits of one run. */
  readonly limits: AcpAgentLimits
  /** Time in milliseconds for the CLI to finish on its own after its input closes, before it is terminated. */
  readonly disposeEofGraceMs: number
  /** Grace in milliseconds between the termination tiers of a CLI process. */
  readonly disposeGraceMs: number
  /** The service that looks the CLI up and starts it. */
  readonly subprocess: Pick<SubprocessRuntime, 'spawn' | 'resolveExecutable'>
  /** Aborts every run when the route unloads. */
  readonly lifetime: AbortSignal
  /** Where a process that could not be closed is reported; the text holds fixed facts only. */
  readonly warn: (message: string) => void
  /** The Host's operating system. */
  readonly platform: NodeJS.Platform
  /** dsh's own environment, which every run inherits. */
  readonly environment: Readonly<NodeJS.ProcessEnv>
}

/** Failure classes of a run that come from the guard and fail the request even after a complete answer. */
const GUARD_CATEGORIES: ReadonlySet<AcpFailureFacts['category']> = new Set([
  'forbidden-tool', 'session-config', 'output-limit', 'protocol',
])

/**
 * Fixed facts of a failure, never text the CLI wrote. A stop reason never comes with them: the run turns one into its
 * own diagnostic.
 */
function factsText(facts: AcpFailureFacts): string {
  const fields = [`stage: ${facts.stage}`, `category: ${facts.category}`]
  if (typeof facts.outcome?.exitCode === 'number') fields.push(`exit code: ${facts.outcome.exitCode}`)
  return fields.join('; ')
}

/** The run's own safe diagnostic, in parentheses, when it has one. */
function detail(result: SubagentResult): string {
  return result.diagnostic === undefined ? '' : ` (${result.diagnostic})`
}

/** A run that started, and the closing of its process. */
interface LaunchedRun {
  readonly run: AcpStreamingRun
  readonly release: () => Promise<void>
}

/** Runs requests through one CLI of the ACP catalog, read-only. */
export class AcpAgentDriver implements AgentCliDriver {
  readonly product: string
  private readonly active = new Set<Promise<void>>()

  /** @param options - the CLI, its configuration, and the services it runs with. */
  constructor(private readonly options: AcpDriverOptions) {
    this.product = options.agent.product
  }

  /**
   * Start the CLI for one request.
   * @param request - what to answer, where, and with which model.
   * @returns the answer text as the CLI writes it, then one finish once the process has exited.
   */
  async* run(request: AgentCliRequest): AsyncGenerator<AgentCliEvent, void> {
    const signal = AbortSignal.any([request.signal, this.options.lifetime])
    const failures: Error[] = []
    const launched = this.launch(request, signal, failures)
    // Counted before the process starts: a CLI still in its handshake when the route unloads is waited for too. A run
    // that fails to start has closed its process before its start rejects.
    this.count(launched.then(({ run, release }) => run.result.then(release, release), () => undefined))
    const { run, release } = await launched
    try {
      for await (const text of run.text) yield { type: 'text', text }
      const result = await run.result
      // A report read before the process exits still fails the request, so the finish waits for the exit.
      await release()
      const failure = this.failure(result, failures, signal)
      if (failure !== undefined) throw failure
      yield { type: 'finish', reason: result.stopReason === 'max-tokens' ? 'max-tokens' : 'stop' }
    } finally {
      // A reader that stops early cancels the run here.
      await release()
    }
  }

  /**
   * Wait until every process this driver started has exited or failed to close, including one still starting.
   * @returns once no run is left.
   */
  async quiesce(): Promise<void> {
    while (this.active.size > 0) await Promise.all(this.active)
  }

  private async start(request: AgentCliRequest, signal: AbortSignal, failures: Error[]): Promise<AcpStreamingRun> {
    const { agent, env, limits, disposeEofGraceMs, disposeGraceMs, subprocess } = this.options
    this.assertSafeEnvironment()
    const launch = agent.launch(request.model)
    try {
      const command = await locateAgent(
        subprocess, { agent, configured: this.options.executable, env }, signal, this.options.platform,
      )
      return await streamAcpRun({ prompt: [{ type: 'text', text: request.prompt }], signal }, {
        product: agent.product,
        signInCommand: agent.loginCommand,
        command,
        args: [...launch.args],
        cwd: request.cwd,
        permission: READ_ONLY_PERMISSION,
        guard: readOnlyGuard(agent, limits),
        env: { ...env, ...launch.env },
        disposeEofGraceMs,
        disposeGraceMs,
        spawn: spec => subprocess.spawn(spec),
        onError: (error) => { failures.push(error) },
      })
    } catch (error: unknown) {
      throw this.startFailure(error, signal)
    }
  }

  /** A run inherits dsh's environment. Fail instead of dropping the variable, which the user set on purpose. */
  private assertSafeEnvironment(): void {
    const unsafe = unsafeVariable(this.options.agent, this.options.environment)
    if (unsafe === undefined) return
    throw agentCliFailure(
      `dsh's environment sets ${unsafe}, which can let ${this.product} do more than read, so dsh did not start it. `
      + 'Remove the variable and restart dsh.',
      'AGENT_CLI_UNSAFE_ENVIRONMENT',
    )
  }

  /**
   * Start a run and pair it with the closing of its process.
   * @returns the run, and its closing, started at most once; a failure to close is reported, not raised.
   */
  private async launch(request: AgentCliRequest, signal: AbortSignal, failures: Error[]): Promise<LaunchedRun> {
    const run = await this.start(request, signal, failures)
    let disposal: Promise<void> | undefined
    const release = (): Promise<void> => (disposal ??= run.dispose().catch((error: unknown) => {
      // A guarded run's teardown failure holds fixed facts in its message; its cause can quote the CLI and stays unread.
      this.options.warn(`llm-agent-cli: a ${this.product} process could not be closed: ${errorMessage(error)}`)
    }))
    return { run, release }
  }

  /**
   * Count work until it settles, so that unloading the route waits for it: a run from its start until its process is
   * closed, which happens as soon as its result settles, whether or not anyone still reads its events.
   */
  private count(work: Promise<void>): void {
    const counted: Promise<void> = work.finally(() => { this.active.delete(counted) })
    this.active.add(counted)
  }

  private startFailure(error: unknown, signal: AbortSignal): LlmError {
    if (signal.aborted) return agentCliFailure(`The ${this.product} request was cancelled`, 'ABORTED', error)
    const code = isHarnessError(error) ? error.code : undefined
    const { loginCommand } = this.options.agent
    switch (code) {
      case 'ACP_AGENT_NOT_INSTALLED':
        return agentCliFailure(
          `${this.product} is not installed where dsh looks for it. Install it, sign in with \`${loginCommand}\` in a terminal, `
          + 'and send the message again.',
          'AGENT_CLI_NOT_INSTALLED',
          error,
        )
      case 'ACP_AGENT_NOT_EXECUTABLE':
        return agentCliFailure(
          `The configured ${this.product} executable is neither an .exe nor a .com file. Correct \`executable\` in the settings of this model route.`,
          'AGENT_CLI_NOT_INSTALLED',
          error,
        )
      default:
        return this.classified(acpFailureFacts(error), error)
    }
  }

  /** The failure of a run that started, or undefined when its answer stands. */
  private failure(result: SubagentResult, failures: readonly Error[], signal: AbortSignal): LlmError | undefined {
    // Teardown is reported by `release`; any other report means the guard or the protocol ended the run.
    const reported = failures.map(failure => ({ failure, facts: acpFailureFacts(failure) }))
      .filter(({ facts }) => facts?.stage !== 'teardown')
    const breach = reported.find(({ facts }) => facts !== undefined && GUARD_CATEGORIES.has(facts.category))
    if (breach !== undefined) return this.classified(breach.facts, breach.failure)
    switch (result.stopReason) {
      case 'completed':
      case 'max-tokens':
        return undefined
      case 'refusal':
        return agentCliFailure(`${this.product} declined to answer this request`, 'CONTENT_REFUSED')
      case 'aborted':
        if (signal.aborted) return agentCliFailure(`The ${this.product} request was cancelled`, 'ABORTED')
        return agentCliFailure(`${this.product} stopped before it finished its answer${detail(result)}`, 'AGENT_CLI_FAILED')
      default: {
        const first = reported[0]
        if (first !== undefined) return this.classified(first.facts, first.failure)
        return agentCliFailure(`${this.product} ended without an answer${detail(result)}`, 'AGENT_CLI_FAILED')
      }
    }
  }

  /** The request failure of a run failure with known facts; the cause stays on the chain for the Host log only. */
  private classified(facts: AcpFailureFacts | undefined, cause: unknown): LlmError {
    if (facts === undefined) return agentCliFailure(`${this.product} could not be started`, 'AGENT_CLI_FAILED', cause)
    const { loginCommand } = this.options.agent
    switch (facts.category) {
      case 'authentication':
        return agentCliFailure(
          `${this.product} is not signed in on this computer. Run \`${loginCommand}\` in a terminal, sign in with your own plan, `
          + 'and send the message again.',
          'MISSING_CREDENTIAL',
          cause,
        )
      case 'forbidden-tool':
        return agentCliFailure(
          `${this.product} reported a tool of kind ${String(facts.tool)}, which does more than read, so dsh ended the run. `
          + 'The tool may already have run: check the workspace for changes.',
          'AGENT_CLI_READ_ONLY_VIOLATION',
          cause,
        )
      case 'session-config':
        return agentCliFailure(
          `${this.product} did not confirm its read-only mode, so dsh ended the run.`,
          'AGENT_CLI_READ_ONLY_VIOLATION',
          cause,
        )
      case 'output-limit':
        return agentCliFailure(
          `${this.product} wrote more than this route accepts, so dsh ended the run. Raise \`maxOutputLength\` or \`maxMessageBytes\` `
          + 'in the settings of this model route if the answer is expected to be that long.',
          'AGENT_CLI_OUTPUT_LIMIT',
          cause,
        )
      default:
        return agentCliFailure(`${this.product} failed (${factsText(facts)})`, 'AGENT_CLI_FAILED', cause)
    }
  }
}
