/**
 * Lifecycle of one Antigravity run: start the official CLI in its headless mode, publish the run once the CLI reports a
 * ready session, settle with the answer of its one turn, and dispose to an empty process range.
 *
 * The provider uses only the CLI's documented headless interface. The CLI keeps its own agent loop, tools, and sign-in.
 * A run is read-only unless its configuration names a mode, and the provider never passes
 * `--dangerously-skip-permissions`.
 *
 * @module @deepseek-ai/dsh-subagent-antigravity/run
 */

import { randomUUID } from 'node:crypto'
import type { AgentCliAccountHandle } from '@deepseek-ai/dsh-agent-accounts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  settleRunResult, subprocessRunHandle, type SubagentResult, type SubagentRun, type SubagentStartRequest,
  type SubagentStopReason,
} from '@deepseek-ai/dsh-subagent'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { AntigravityEvents, type AntigravityOutputLimits, type AntigravityResult } from './events.ts'
import { AntigravityError, AntigravityRunError } from './failure.ts'
import { READ_ONLY_SETTINGS } from './read-only.ts'

/**
 * Values of the CLI's `--mode` option a run can use. `plan` is left out: the CLI ignores it while slash commands are off,
 * so offering it would promise a read-only run that is not one.
 */
export const ANTIGRAVITY_MODES = ['accept-edits', 'auto'] as const

/** One {@link ANTIGRAVITY_MODES} value. */
export type AntigravityMode = typeof ANTIGRAVITY_MODES[number]

/** Permission modes the CLI documents as asking before every write, command, and MCP call. */
const REVIEWING_PERMISSION_MODES: readonly string[] = ['request-review', 'strict']

/**
 * Permission modes a run with a configured mode accepts: the reviewing ones, and the one that only adds commands inside
 * the CLI's terminal sandbox. A mode a later CLI version adds is refused until it is listed here.
 */
const CONFIGURED_PERMISSION_MODES: readonly string[] = [...REVIEWING_PERMISSION_MODES, 'proceed-in-sandbox']

/** Status of a turn that ended with an answer. */
const SUCCESS = 'SUCCESS'

/** Fully resolved inputs of one run. */
export interface AntigravityRunSpec {
  /** Absolute path of the CLI. */
  readonly executable: string
  /** Working directory of the process, which the CLI takes as its workspace. */
  readonly cwd: string
  /** Bounds of the CLI output the run holds in memory. */
  readonly limits: AntigravityOutputLimits
  /** Model slug; omitted to use the one the CLI's settings select. */
  readonly model?: string
  /** Execution mode; omitted for a read-only run. */
  readonly mode?: AntigravityMode
  /** Explicit environment entries over the credential-scrubbed parent environment. */
  readonly env: Readonly<Record<string, string>>
  /** Grace between termination tiers, and the longest wait for the exit facts of a process whose output ended. */
  readonly disposeGraceMs: number
  /** `ctx.subprocess.spawn`. */
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Receives a failure of the published run, which its result reports as `error`. */
  readonly onError: (error: Error, stopReason: SubagentStopReason) => void
  /** This CLI's `ctx.agentAccounts` registration, which explains a failure while the CLI is signed out. */
  readonly account: Pick<AgentCliAccountHandle, 'explainFailure'> | undefined
}

/**
 * Check that a task is text the CLI's input accepts.
 * @param prompt - task content from the subagent service.
 * @returns the text of each block, in order.
 * @throws {AntigravityError} `ANTIGRAVITY_INVALID_TASK` for a block that is not text, or when no block holds text.
 */
export function textTask(prompt: readonly ContentBlock[]): string[] {
  const texts = prompt.map((block) => {
    if (block.type === 'text') return block.text
    throw new AntigravityError('subagent-antigravity: the task must contain only text blocks', 'ANTIGRAVITY_INVALID_TASK')
  })
  if (texts.every(text => text.trim().length === 0)) {
    throw new AntigravityError('subagent-antigravity: the task must not be empty', 'ANTIGRAVITY_INVALID_TASK')
  }
  return texts
}

/**
 * Arguments of a headless run whose task arrives on standard input, where it is neither limited by the command-line
 * length nor visible in the process list. `--disable-slash-commands` keeps a task that starts with `/` a task.
 * `--no-server` runs the agent inside this process instead of a shared server that would outlive the run.
 * Without a mode, `--settings` makes the run read-only. Each configured value shares one argument with its option, so it
 * cannot be read as another option.
 * @param options - the configured model and mode.
 * @returns the arguments after the executable.
 */
export function headlessArguments(options: Pick<AntigravityRunSpec, 'model' | 'mode'>): string[] {
  return [
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--no-server',
    ...options.model === undefined ? [] : [`--model=${options.model}`],
    options.mode === undefined ? `--settings=${READ_ONLY_SETTINGS}` : `--mode=${options.mode}`,
  ]
}

/** Refuse a session whose reported permissions are broader than its configuration asked for, or are not reported. */
function assertPermissionMode(reported: string | undefined, mode: AntigravityMode | undefined): void {
  const accepted = mode === undefined ? REVIEWING_PERMISSION_MODES : CONFIGURED_PERMISSION_MODES
  if (reported !== undefined && accepted.includes(reported)) return
  throw new AntigravityRunError(
    { stage: 'initialize', category: 'permission-mode' },
    `the CLI reported permission mode ${JSON.stringify(reported)} for ${mode === undefined ? 'a read-only run' : `mode ${mode}`}`,
  )
}

/** The one input line of a run: a user message with the task's text blocks. */
function taskLine(texts: readonly string[]): string {
  return `${JSON.stringify({ event: 'user', message: { content: texts.map(text => ({ type: 'text', text })) } })}\n`
}

/** End the process range and wait until it is empty. */
async function endChild(child: SubprocessHandle): Promise<void> {
  child.terminate()
  try {
    await child.waitForExit()
  } catch (error: unknown) {
    throw new AntigravityRunError({ stage: 'teardown', category: 'unknown' }, error)
  }
}

/** Add how the process ended to a failure that its closed output reported, once that is known. */
async function withExitFacts(error: unknown, child: SubprocessHandle, graceMs: number): Promise<unknown> {
  if (!(error instanceof AntigravityRunError) || error.facts.category !== 'process') return error
  try {
    // The output can close shortly before the exit is reported, or in a process that keeps running.
    if (!await child.waitForExit(AbortSignal.timeout(Math.ceil(graceMs)))) return error
    return new AntigravityRunError({ ...error.facts, outcome: await child.done }, error.cause)
  } catch (_exitUnobserved) {
    return error
  }
}

/** The run's result for a turn the CLI ended. */
function answerOf(result: AntigravityResult): SubagentResult {
  if (result.status !== SUCCESS) {
    throw new AntigravityRunError({ stage: 'turn', category: 'product-error', status: result.status }, result.error)
  }
  if (result.response.trim().length === 0) throw new AntigravityRunError({ stage: 'turn', category: 'invalid-result' })
  return {
    output: [{ type: 'text', text: result.response }],
    stopReason: 'completed',
    ...result.usage === undefined ? {} : { usage: result.usage },
  }
}

/**
 * Start the CLI and publish its run.
 * @param request - the task and its cancellation.
 * @param spec - executable, workspace, model, environment, process service, and failure reporting.
 * @returns the run, once the CLI reports a ready session.
 * @throws {AntigravityError} `ANTIGRAVITY_INVALID_TASK` before anything starts, or `ANTIGRAVITY_RUN_FAILED` when the
 *   CLI does not become ready or reports broader permissions than configured; its process range is empty then, unless
 *   the message also names a `teardown` failure.
 * @throws the signal's reason when the request is cancelled first.
 */
export async function startAntigravityRun(request: SubagentStartRequest, spec: AntigravityRunSpec): Promise<SubagentRun> {
  const texts = textTask(request.prompt)
  request.signal.throwIfAborted()
  let child: SubprocessHandle
  try {
    child = spec.spawn({
      argv: [spec.executable, ...headlessArguments(spec)],
      cwd: spec.cwd,
      stdio: { stdin: { data: taskLine(texts) }, stdout: 'pipe', stderr: 'inherit' },
      graceMs: spec.disposeGraceMs,
      env: { ...spec.env },
    })
  } catch (error: unknown) {
    throw new AntigravityRunError({ stage: 'initialize', category: 'process-start' }, error)
  }
  const events = new AntigravityEvents(child.stdout as NonNullable<SubprocessHandle['stdout']>, spec.limits, spec.mode === undefined)

  // Settles a wait that the output alone would leave pending: a process that never started, or a cancellation.
  const interrupted = Promise.withResolvers<never>()
  interrupted.promise.catch(() => {})
  let stage: 'initialize' | 'turn' = 'initialize'
  child.done.then(
    // A process the CLI left behind could hold the output open after the CLI itself has exited.
    () => { child.terminate() },
    (error: unknown) => { interrupted.reject(new AntigravityRunError({ stage, category: 'process-start' }, error)) },
  )
  let cancelled = false
  const requestCancel = (): void => {
    cancelled = true
    interrupted.reject(request.signal.reason)
    // The input is closed after the task, so ending the process is the only way to stop the turn.
    child.terminate()
  }
  request.signal.addEventListener('abort', requestCancel, { once: true })

  try {
    assertPermissionMode(await Promise.race([events.initialized(), interrupted.promise]), spec.mode)
  } catch (error: unknown) {
    request.signal.removeEventListener('abort', requestCancel)
    const failure = await withExitFacts(error, child, spec.disposeGraceMs)
    await endChild(child).catch((teardown: unknown) => {
      throw new AntigravityError(
        `${errorMessage(failure)}; ${errorMessage(teardown)}`, 'ANTIGRAVITY_RUN_FAILED',
        { cause: /* plain-error: keeps both failures on one cause chain. */ new AggregateError([failure, teardown]) },
      )
    })
    request.signal.throwIfAborted()
    throw failure
  }
  stage = 'turn'

  let diagnostic: string | undefined
  const attempt = async (): Promise<SubagentResult> => {
    try {
      return answerOf(await Promise.race([events.result(), interrupted.promise]))
    } catch (error: unknown) {
      const failure = await withExitFacts(error, child, spec.disposeGraceMs)
      // Nothing reads the output any more, so a process that is still working would work unobserved.
      child.terminate()
      if (cancelled || !(failure instanceof AntigravityRunError)) throw failure
      diagnostic = failure.diagnostic
      if (!failure.signInMayExplain) throw failure
      const signedOut = await spec.account?.explainFailure(failure, failure.diagnostic, request.signal)
      if (signedOut === undefined) throw failure
      diagnostic = signedOut.message
      throw signedOut
    }
  }
  const result = settleRunResult({
    attempt,
    collectOutput: () => {
      const text = events.text()
      return text.length === 0 ? [] : [{ type: 'text', text }]
    },
    collectDiagnostic: () => diagnostic,
    collectUsage: () => events.usage(),
    cancelled: () => cancelled,
    onError: spec.onError,
    signal: request.signal,
    onAbort: requestCancel,
  })
  return subprocessRunHandle({
    id: brandString<SessionId>(randomUUID()),
    result,
    signal: request.signal,
    onAbort: requestCancel,
    requestCancel,
    teardown: () => endChild(child),
  })
}
