/**
 * Fresh-process ACP subagent client. Drives one child session and owns cancellation and
 * quiescent disposal. Other provider packages import it as `@deepseek-ai/dsh-subagent-acp/run`.
 *
 * @module @deepseek-ai/dsh-subagent-acp/run
 */

import { randomUUID } from 'node:crypto'
import { Readable as NodeReadable, Writable as NodeWritable } from 'node:stream'
import {
  client as createAcpClientApp,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type ContentBlock as AcpContentBlock,
  type StopReason,
  type ToolKind,
} from '@agentclientprotocol/sdk'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { AssistantOutputFold, settleRunResult, subprocessRunHandle } from '@deepseek-ai/dsh-subagent'
import type {
  SubagentResult, SubagentRun, SubagentStartRequest, SubagentStopReason, SubagentUsage,
} from '@deepseek-ai/dsh-subagent'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { guardedInput, isRecord, isToolKind, type ChildReport } from './guarded-input.ts'
import { TextQueue } from './text-queue.ts'

/** Fixed response to child permission requests: reject by default, or select the first allow option. */
export type PermissionPolicy = 'allow' | 'reject'

/** Names a product in failure text the parent model reads; both values are fixed by the calling package. */
export interface AcpProduct {
  /** Product name; omitted for a generic ACP command, which failures call `ACP`. */
  readonly product?: string
  /** Terminal command that signs the user in, named when the child answers that authentication is required. */
  readonly signInCommand?: string
}

/**
 * Limits enforced on what the child reports about itself. The first report outside them, or that cannot be read, ends
 * the run as failed and terminates the child. The child's stderr is dropped. A child that acts without reporting is not
 * detected, so this backs up the child's own restrictions and does not replace them. A report read after the child's
 * answer can no longer change the result: it still terminates the child, and `onError` receives the failure. Every
 * line of a chunk is read before the client sees any of them, so a report in the same chunk as the answer fails the run.
 */
export interface AcpRunGuard {
  /**
   * Tool kinds the child may run. A call of another kind, or of no reported kind, is accepted only while no report
   * said that its tool ran: it can be pending, or fail without having started. A call that once ran stays so, whatever
   * its later updates say or leave out.
   */
  readonly allowedToolKinds: readonly ToolKind[]
  /** Session configuration options the child must report, by option id, with their only accepted value. */
  readonly requiredConfig: Readonly<Record<string, string>>
  /** Longest protocol message accepted from the child, in bytes. */
  readonly maxMessageBytes: number
  /** Most assistant text and tool-call ids retained for the run, in UTF-16 code units. */
  readonly maxOutputLength: number
}

/** Resolved spawn spec for an ACP child process (no defaults — see Config). */
export interface AcpRunSpec extends AcpProduct {
  /** The executable to spawn (the child ACP agent). */
  command: string
  /** Arguments passed to {@link command}. */
  args: string[]
  /**
   * Absolute working directory for the child process AND its ACP session
   * `cwd`, selected before provider startup.
   */
  cwd: string
  /** How to auto-answer the child's permission prompts. */
  permission: PermissionPolicy
  /** Limits on the child's reported behavior; omitted to accept whatever the configured command does. */
  guard?: AcpRunGuard
  /**
   * Extra environment variables to ADD for the child (e.g. the child harness's
   * `DEEPSEEK_API_KEY`). Merged on top of the subprocess seam's scrubbed
   * parent env. A value here is forwarded even if its name matches the
   * credential-scrub pattern (an explicit opt-in for the child's own creds).
   * Explicit `DSH_*` entries are deployment-owned facts for the child harness
   * (e.g. `DSH_PERMISSION_MODE`); they simply merge after the scrub that
   * dropped their stale ambient namesakes.
   */
  env: Record<string, string>
  /**
   * Grace period (ms) for the child's EOF-driven quiesce in
   * {@link SubagentRun.dispose} — the window to flush persistence and tear down
   * its OWN nested subprocesses before the parent escalates to a signal. The
   * plugin fills this from its `disposeEofGraceMs` config.
   */
  disposeEofGraceMs: number
  /**
   * Process-observation and termination-escalation grace (ms). Failure
   * classification waits at most this long for structured exit facts; POSIX
   * dispose also waits this long after `SIGTERM` before `SIGKILL`, while
   * Windows force-terminates directly. The plugin fills it from
   * `disposeGraceMs`.
   */
  disposeGraceMs: number
  /**
   * Spawn function from the subprocess seam (`ctx.subprocess.spawn`), so the
   * child rides the shared scrub, managed-range teardown, and service-owned
   * lifetime instead of a package-local child_process path.
   */
  spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /**
   * Host sink for startup, published-run, or teardown failures. Model-visible
   * text uses fixed safe facts, while this callback retains the original Error
   * when one exists. In a guarded run the Error's own message holds the safe
   * facts and its `cause` is the original, which can quote the child. A throw
   * from the sink itself is contained.
   */
  onError?: (error: Error, stopReason: SubagentStopReason) => void
}

/** EOF grace for child flush and nested-process teardown; wider than the signal grace below. */
export const DEFAULT_DISPOSE_EOF_GRACE_MS = 6_000

/** Default POSIX grace between SIGTERM and SIGKILL on dispose (the `disposeGraceMs` config). */
export const DEFAULT_DISPOSE_GRACE_MS = 3_000

/** The step of a run that failed. */
export type AcpFailureStage = 'initialize' | 'new-session' | 'prompt' | 'process' | 'teardown'

/** The class of a failure, from the protocol operation and what the child reported. */
export type AcpFailureCategory =
  | 'protocol'
  | 'configuration'
  | 'transport'
  | 'process-start'
  | 'process-exit'
  | 'remote-limit'
  | 'authentication'
  | 'forbidden-tool'
  | 'session-config'
  | 'output-limit'
  | 'unknown'

/** Closed facts of one failure. None of them quotes the child, the task, or the account. */
export interface AcpFailureFacts {
  /** The step that failed. */
  readonly stage: AcpFailureStage
  /** The class of the failure. */
  readonly category: AcpFailureCategory
  /** The child's terminal reason, when its prompt answer ended the run. */
  readonly stopReason?: StopReason | 'unknown'
  /** How the child process exited, when that was observed. */
  readonly outcome?: SubprocessOutcome | undefined
  /** Kind of the tool call that a {@link AcpRunGuard} refused. */
  readonly tool?: ToolKind | 'unknown'
}

interface AcpPermissionDecision {
  readonly policy: PermissionPolicy
  readonly request: ToolKind | 'unknown'
  readonly decision: 'allowed' | 'denied'
}

/** Most stderr of a guarded child held in memory; nothing reads it, because it can quote the task or an account. */
const DROPPED_STDERR_BYTES = 1_024

/** Fixed safe failure text derived only from provider-owned structured facts. */
function failureDiagnostic(facts: AcpFailureFacts, { product, signInCommand }: AcpProduct): string {
  const fields = [
    `provider: ${product ?? 'ACP'}`,
    `stage: ${facts.stage}`,
    `category: ${facts.category}`,
  ]
  if (facts.tool !== undefined) fields.push(`tool kind: ${facts.tool}`)
  if (facts.stopReason !== undefined) fields.push(`stop reason: ${facts.stopReason}`)
  if (facts.outcome?.exitCode !== null && facts.outcome?.exitCode !== undefined) {
    fields.push(`exit code: ${facts.outcome.exitCode}`)
  }
  /* v8 ignore next -- Windows does not report POSIX child signals in SubprocessOutcome. */
  if (facts.outcome?.signal !== null && facts.outcome?.signal !== undefined) {
    fields.push(`signal: ${facts.outcome.signal}`)
  }
  const failure = `Subagent failure (${fields.join('; ')})`
  return facts.category === 'authentication' && signInCommand !== undefined
    ? `${failure}. Ask the user to sign in with \`${signInCommand}\` in a terminal; do not run it yourself.`
    : failure
}

/** Fixed permission fact; ACP tool titles and option text never enter it. */
function permissionDiagnostic(permission: AcpPermissionDecision): string {
  return `ACP unattended decision (policy: ${permission.policy}; request: ${permission.request}; decision: ${permission.decision})`
}

/** Put the operation failure first, followed by the latest permission decision. */
function diagnosticText(
  facts: AcpFailureFacts, product: AcpProduct, permission: AcpPermissionDecision | undefined,
): string {
  const failure = failureDiagnostic(facts, product)
  return permission === undefined ? failure : `${failure}\n${permissionDiagnostic(permission)}`
}

class AcpRunFailure extends /* plain-error: Read through its closed facts; the subagent service owns the failure result. */ Error {
  constructor(readonly facts: AcpFailureFacts, cause: unknown, product: AcpProduct = {}) {
    super(
      `subagent-acp: ${failureDiagnostic(facts, product)}`,
      { cause },
    )
    this.name = 'AcpRunFailure'
  }
}

/**
 * Read the closed facts of a failure this module raised, so a caller can classify it without parsing its text.
 * @param error - a rejection of {@link startAcpRun} or {@link streamAcpRun}, or an Error that `onError` received in a
 * run with a guard. An `AggregateError` of a failed startup and a failed cleanup yields the startup's facts.
 * @returns the facts, or undefined for a failure this module did not classify, such as a local cancellation.
 */
export function acpFailureFacts(error: unknown): AcpFailureFacts | undefined {
  if (error instanceof AcpRunFailure) return error.facts
  if (error instanceof AggregateError) return error.errors.map(acpFailureFacts).find(facts => facts !== undefined)
  return undefined
}

/**
 * Hide a pre-spawn workspace/configuration failure behind fixed safe facts.
 * @param cause - original Host failure retained on the Error cause chain.
 * @param product - the product the failure names.
 * @returns an Error whose message contains only the fixed ACP failure line.
 */
export function acpConfigurationFailure(cause: unknown, product?: AcpProduct): Error {
  return new AcpRunFailure({ stage: 'initialize', category: 'configuration' }, cause, product)
}

/** ACP's `authRequired` error: the child needs a sign-in that only the user can perform. */
const AUTH_REQUIRED_CODE = -32_000

function isAuthRequired(error: unknown): boolean {
  return error instanceof RequestError && error.code === AUTH_REQUIRED_CODE
}

/** Keep only the closed ACP tool-kind vocabulary; future values use a fixed fallback. */
function permissionRequestKind(kind: ToolKind | null | undefined): ToolKind | 'unknown' {
  return isToolKind(kind) ? kind : 'unknown'
}

/** Bounded managed-range exit wait: observes the handle's range until it is empty or `ms` elapses. */
async function rangeExitsWithin(child: SubprocessHandle, ms: number): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, ms)
  try {
    return await child.waitForExit(controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Cooperative teardown ladder for an out-of-process agent, over the seam's
 * public verbs; resolves only at whole-range quiescence: stdin EOF (the child's
 * window to flush persistence and reap its own descendants), then the
 * terminate() escalation (SIGTERM → spec grace → SIGKILL) and its
 * whole-range exit proof.
 * @param child - the spawned ACP child's handle.
 * @param eofGraceMs - tier-1 window after stdin EOF.
 */
export async function disposeAcpChild(child: SubprocessHandle, eofGraceMs: number): Promise<void> {
  const failures: Error[] = []
  child.stdin?.end()
  let exited = false
  try {
    exited = await rangeExitsWithin(child, eofGraceMs)
  } catch (error: unknown) {
    failures.push(toError(error))
  }
  if (exited) return
  // terminate() owns the bounded SIGTERM→SIGKILL timer. Its unbounded wait is
  // the process owner's exit proof, not a second derived grace that can overflow.
  child.terminate()
  try {
    await child.waitForExit()
  } catch (error: unknown) {
    failures.push(toError(error))
  }
  if (failures.length === 1) throw failures[0] as Error
  if (failures.length > 1) throw new AggregateError(failures, 'ACP subprocess teardown failed')
}

/**
 * Map an ACP {@link StopReason} to a harness {@link SubagentStopReason}.
 * @param reason - the terminal reason from the child's `session/prompt` response.
 * @returns the harness equivalent; `max_turn_requests` and any unknown future
 * variant map to `error`, so an unclean stop is never reported as `completed`.
 */
export function acpStopReason(reason: StopReason): SubagentStopReason {
  switch (reason) {
    case 'end_turn':
      return 'completed'
    case 'max_tokens':
      return 'max-tokens'
    case 'refusal':
      return 'refusal'
    case 'cancelled':
      return 'aborted'
    // `max_turn_requests` (the child hit its turn-request budget) has no direct
    // harness equivalent and means the task did NOT finish cleanly — surface it
    // as a generic failure so the consumer maps it to an isError result rather
    // than reporting a partial answer as success.
    case 'max_turn_requests':
      return 'error'
    // ACP StopReason is a closed wire union, but a future SDK could add a
    // variant; treat an unknown terminal reason as a failure (never silently
    // 'completed').
    default:
      return 'error'
  }
}

/**
 * Collect the text of an ACP content block (non-text blocks contribute nothing).
 * @param content - the content block off a streamed `agent_message_chunk`.
 * @returns the block's text, or `''` for a non-text block.
 */
export function acpContentText(content: AcpContentBlock): string {
  return content.type === 'text' ? content.text : ''
}

/**
 * Translate the harness prompt blocks into ACP prompt blocks (text only).
 * @param prompt - the harness prompt; non-text blocks are dropped.
 * @returns the ACP text blocks, in order.
 */
export function toAcpPrompt(prompt: ContentBlock[]): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = []
  for (const block of prompt) {
    if (block.type === 'text') blocks.push({ type: 'text', text: block.text })
  }
  return blocks
}

/** Normalize an unknown thrown value to an Error (the catch binding is `unknown`). */
function toError(value: unknown): Error {
  // The catch only sees rejections from the ACP SDK RPCs and the spawn `error`
  // event, which are always `Error`s; the `String(value)` arm is a defensive
  // fallback for a non-Error throw that the typed APIs cannot produce.
  /* v8 ignore next */
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Report a Host failure without letting the observation sink replace it.
 * @param original - the failure itself, for a run without a guard.
 * @param safe - the same failure behind its safe facts, for a guarded run.
 */
function reportFailure(spec: AcpRunSpec, original: unknown, safe: AcpRunFailure): void {
  try {
    spec.onError?.(spec.guard === undefined ? toError(original) : safe, 'error')
  } catch (_diagnosticSinkFailed) {
    // Host diagnostic logging cannot replace the child failure.
  }
}

/** Classify an unpublished failure from the active protocol operation and observed process facts. */
function startupFailure(
  error: unknown,
  stage: Extract<AcpFailureStage, 'initialize' | 'new-session'>,
  outcome: SubprocessOutcome | undefined,
  product: AcpProduct,
): AcpRunFailure {
  return new AcpRunFailure(
    /* v8 ignore next -- Windows anonymous pipes cannot expose a live-child protocol close during startup. */
    outcome === undefined
      ? { stage, category: 'transport' }
      : { stage, category: 'process-exit', outcome },
    error,
    product,
  )
}

/** Map one remote terminal reason to the optional safe failure line it needs. */
function terminalFailure(
  reason: StopReason,
  permission: AcpPermissionDecision | undefined,
  product: AcpProduct,
): string | undefined {
  switch (reason) {
    case 'end_turn':
      return undefined
    case 'max_turn_requests':
      return diagnosticText({
        stage: 'prompt',
        category: 'remote-limit',
        stopReason: 'max_turn_requests',
      }, product, permission)
    case 'max_tokens':
    case 'refusal':
    case 'cancelled':
      return permission === undefined
        ? undefined
        : permissionDiagnostic(permission)
    default:
      return diagnosticText({ stage: 'prompt', category: 'unknown', stopReason: 'unknown' }, product, permission)
  }
}

/**
 * The counts of a prompt answer's `usage` that are numbers. Settlement keeps only the ones that are token counts.
 * @param usage - the answer's `usage`, unstable in ACP and absent when the agent reports none.
 * @returns the numeric input and output counts, or undefined when neither is a number.
 */
function promptUsage(
  usage: { readonly inputTokens?: unknown; readonly outputTokens?: unknown } | null | undefined,
): SubagentUsage | undefined {
  const inputTokens = usage?.inputTokens
  const outputTokens = usage?.outputTokens
  const counts: SubagentUsage = {
    ...typeof inputTokens === 'number' ? { inputTokens } : {},
    ...typeof outputTokens === 'number' ? { outputTokens } : {},
  }
  return Object.keys(counts).length === 0 ? undefined : counts
}

/** A run whose answer text also arrives while the child writes it. */
export interface AcpStreamingRun extends SubagentRun {
  /**
   * The answer text in the order the child sent it, with the same text the result holds: text sent before the prompt,
   * or after a guard ended the run, is left out. Text that arrives while the reader waits is joined into one item. It
   * ends once {@link SubagentRun.result} settles and never throws; read it once.
   */
  readonly text: AsyncIterable<string>
}

/**
 * Start and publish one ACP child after initialization and session creation.
 * Child failures resolve through the run result. Startup rejects with fixed
 * safe facts after provider-owned cleanup; successful cleanup proves managed
 * range quiescence. Cleanup failure preserves startup plus teardown facts for an ordinary
 * failure, or teardown alone after cancellation, without claiming quiescence.
 * Disposal cancels, terminates, and settles the child's managed range.
 * @param request - the start request; its signal is the cancellation channel.
 * @param spec - the resolved spawn spec: command/args/cwd, env, permission
 * policy, dispose graces, and the optional error sink.
 * @returns the ready run handle for the child subprocess.
 */
export function startAcpRun(request: SubagentStartRequest, spec: AcpRunSpec): Promise<SubagentRun> {
  return launchAcpRun(request, spec, undefined)
}

/**
 * Start one ACP child as {@link startAcpRun} does, and also hand its answer text out while the child writes it. The
 * result, the failures, and the disposal are those of {@link startAcpRun}.
 * @param request - the start request; only its prompt and signal are read.
 * @param spec - the resolved spawn spec.
 * @returns the ready run handle, with the answer text as it arrives.
 */
export async function streamAcpRun(
  request: Pick<SubagentStartRequest, 'prompt' | 'signal'>, spec: AcpRunSpec,
): Promise<AcpStreamingRun> {
  const text = new TextQueue()
  const run = await launchAcpRun(request, spec, (chunk) => { text.push(chunk) })
  const close = (): void => { text.close() }
  // The result settles every failure of the child, so both arms only end the text.
  void run.result.then(close, close)
  return { id: run.id, result: run.result, dispose: () => run.dispose(), text }
}

/**
 * The run of {@link startAcpRun}.
 * @param onText - receives each piece of answer text the result keeps, in order, before the result settles.
 */
async function launchAcpRun(
  request: Pick<SubagentStartRequest, 'prompt' | 'signal'>, spec: AcpRunSpec, onText: ((text: string) => void) | undefined,
): Promise<SubagentRun> {
  if (request.signal.aborted) throw new Error('subagent request was aborted before the ACP child started')
  // ACP session ids are unique only within the child server. The lifecycle id
  // is minted in the parent namespace so fresh processes cannot collide with
  // each other or with a local agent that happens to use the same session id.
  const id = brandString<SessionId>(randomUUID())

  // Without a guard, keep diagnostics on parent stderr ('inherit'); only ACP
  // output contributes to the result. The seam's scrub drops ambient credentials
  // and DSH_* names while spec.env (the child's own key, its deployment facts) merges after it.
  const { guard } = spec
  let child: SubprocessHandle
  try {
    child = spec.spawn({
      argv: [spec.command, ...spec.args],
      cwd: spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: guard === undefined ? 'inherit' : { maxBytes: DROPPED_STDERR_BYTES } },
      graceMs: spec.disposeGraceMs,
      env: spec.env,
    })
  } catch (error: unknown) {
    const failure = new AcpRunFailure({ stage: 'process', category: 'process-start' }, error, spec)
    reportFailure(spec, error, failure)
    throw failure
  }
  /* v8 ignore start -- 'pipe' dispositions expose both streams by the seam contract; defensive. */
  if (child.stdin === undefined || child.stdout === undefined) {
    throw new Error('subagent-acp: subprocess implementation dropped a piped protocol stream')
  }
  /* v8 ignore stop */
  let processOutcome: SubprocessOutcome | undefined
  let processFailure: Error | undefined
  const processDone = child.done.then(
    (outcome) => {
      processOutcome = outcome
      return outcome
    },
    (error: unknown) => {
      processFailure = toError(error)
      throw processFailure
    },
  )

  // A rejected direct result surfaces into the startup race; a clean exit must
  // never win it, so the success arm parks forever. (The ACP connection
  // observing its streams closing bounds a child that exits without speaking
  // the protocol.)
  const processRejected: Promise<never> = processDone.then(
    /* v8 ignore next -- the success arm's never-settling executor is intentionally empty. */
    () => new Promise<never>(() => {}),
    (err: unknown) => Promise.reject(toError(err)),
  )
  processRejected.catch(() => { /* observed by the startup race; never unhandled */ })

  const observeProcessOutcome = async (signal?: AbortSignal): Promise<SubprocessOutcome | undefined> => {
    if (processOutcome !== undefined) return processOutcome
    const timeout = AbortSignal.timeout(Math.ceil(spec.disposeGraceMs))
    const bound = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const aborted = Promise.withResolvers<undefined>()
    /* v8 ignore next -- Windows cannot expose the live-child protocol close needed to await this abort. */
    const onObservationAbort = (): void => { aborted.resolve(undefined) }
    bound.addEventListener('abort', onObservationAbort, { once: true })
    /* v8 ignore next -- closes the event-loop race between listener registration and the preceding derived-signal check. */
    if (bound.aborted) onObservationAbort()
    try {
      return await Promise.race([processDone, aborted.promise])
    } catch {
      // A provider rejection after handle publication leaves no direct outcome;
      // the active protocol failure remains authoritative.
      return processOutcome
    } finally {
      bound.removeEventListener('abort', onObservationAbort)
    }
  }

  // Startup rollback and the published handle share one process teardown.
  let processDisposal: Promise<void> | undefined
  const disposeProcess = (): Promise<void> => (processDisposal ??= disposeAcpChild(child, spec.disposeEofGraceMs))

  // ACP exposes no complete assistant messages, so the shared fold selects its
  // accumulated assistant text.
  const fold = new AssistantOutputFold()
  // Shared mutable state keeps cancellation visible across async closures.
  const flags: { cancelled: boolean; prompted: boolean; answered: boolean; violation: AcpRunFailure | undefined } = {
    cancelled: false, prompted: false, answered: false, violation: undefined,
  }
  let latestPermission: AcpPermissionDecision | undefined
  let startupStage: Extract<AcpFailureStage, 'initialize' | 'new-session'> = 'initialize'

  const violated = Promise.withResolvers<never>()
  violated.promise.catch(() => { /* observed by the startup and prompt races; never unhandled */ })
  /** End the run at its first breach of the guard; the child gets no EOF grace in which to continue. */
  const violate = (facts: Omit<AcpFailureFacts, 'stage'>, detail: string): AcpRunFailure => {
    if (flags.violation !== undefined) return flags.violation
    const failure = new AcpRunFailure(
      { stage: flags.prompted ? 'prompt' : startupStage, ...facts },
      /* plain-error: Host-log detail behind the safe failure; nothing classifies it. */ new Error(detail),
      spec,
    )
    flags.violation = failure
    violated.reject(failure)
    child.terminate()
    // The result already carries the answer, so the breach can reach the Host log only.
    if (flags.answered) reportFailure(spec, failure, failure)
    return failure
  }
  let retainedLength = 0
  const retain = (text: string, limits: AcpRunGuard): void => {
    retainedLength += text.length
    if (retainedLength > limits.maxOutputLength) {
      violate({ category: 'output-limit' }, `ACP child output exceeded ${limits.maxOutputLength} code units`)
    }
  }
  const toolCalls = new Map<string, { readonly kind: ToolKind | undefined; readonly ran: boolean }>()
  const checkToolCall = (call: Extract<ChildReport, { type: 'tool-call' }>, limits: AcpRunGuard): void => {
    const previous = toolCalls.get(call.id)
    if (previous === undefined) retain(call.id, limits)
    // An update repeats only what changed, so the last reported kind stands, and a tool that ran did run.
    const kind = call.kind ?? previous?.kind
    const ran = previous?.ran === true || call.ran === true
    toolCalls.set(call.id, { kind, ran })
    if (!ran || (kind !== undefined && limits.allowedToolKinds.includes(kind))) return
    const tool = kind ?? 'unknown'
    violate({ category: 'forbidden-tool', tool }, `ACP child ran a tool of kind ${tool}`)
  }
  const checkConfig = (options: readonly unknown[] | null | undefined, limits: AcpRunGuard): void => {
    for (const [id, required] of Object.entries(limits.requiredConfig)) {
      const option = options?.find((candidate): candidate is Record<string, unknown> => isRecord(candidate) && candidate.id === id)
      if (option?.currentValue !== required) {
        violate({ category: 'session-config' }, `ACP child did not report session option ${id} as ${required}`)
      }
    }
  }
  const checkReport = (report: ChildReport, limits: AcpRunGuard): void => {
    switch (report.type) {
      case 'text':
        // Text sent before the prompt, such as a startup notice, is no part of the answer.
        if (!flags.prompted) return
        retain(report.text, limits)
        if (flags.violation === undefined) {
          fold.pushText(report.text)
          onText?.(report.text)
        }
        return
      case 'tool-call':
        checkToolCall(report, limits)
        return
      case 'config':
        checkConfig(report.options, limits)
        return
      case 'unreadable':
        violate({ category: 'protocol' }, 'ACP child sent a session update that cannot be read')
    }
  }

  // A guard takes the session updates off the stream, so this handler serves runs without one.
  const clientApp = createAcpClientApp({ name: 'deepseek-harness-subagent-acp' })
    .onNotification(methods.client.session.update, ({ params }) => {
      const update = params.update
      if (update.sessionUpdate === 'agent_message_chunk') {
        const text = acpContentText(update.content)
        fold.pushText(text)
        onText?.(text)
      }
      // Other updates (thoughts, tool calls, plans) are consumed but not
      // surfaced — the subagent returns only its final answer.
      return Promise.resolve()
    })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      // Auto-answer by the configured policy. `allow` selects the first option
      // whose kind is `allow_once` or `allow_always`; if the child offered none (or we
      // reject), answer `cancelled` so the child does not proceed.
      if (spec.permission === 'allow') {
        const allow = params.options.find(o => o.kind === 'allow_once' || o.kind === 'allow_always')
        if (allow !== undefined) {
          latestPermission = {
            policy: 'allow',
            request: permissionRequestKind(params.toolCall.kind),
            decision: 'allowed',
          }
          return Promise.resolve({ outcome: { outcome: 'selected', optionId: allow.optionId } })
        }
      }
      latestPermission = {
        policy: spec.permission,
        request: permissionRequestKind(params.toolCall.kind),
        decision: 'denied',
      }
      return Promise.resolve({ outcome: { outcome: 'cancelled' } })
    })

  const childOutput = NodeReadable.toWeb(child.stdout) as ReadableStream<Uint8Array>
  const connection = clientApp.connect(ndJsonStream(
    NodeWritable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    guard === undefined
      ? childOutput
      : childOutput.pipeThrough(guardedInput({
        maxMessageBytes: guard.maxMessageBytes,
        onExceeded: () => violate(
          { category: 'output-limit' }, `ACP child message exceeded ${guard.maxMessageBytes} bytes`,
        ),
        onReport: (report) => { checkReport(report, guard) },
      })),
  ))
  const agent = connection.agent

  let sessionId: string | undefined
  // Cancellation settles the result without waiting for a cooperative child.
  let signalCancelSettled!: () => void
  const cancelSettled = new Promise<void>((resolve) => { signalCancelSettled = resolve })
  const requestCancel = (): void => {
    if (flags.cancelled) return
    flags.cancelled = true
    signalCancelSettled()
    // Best-effort ACP cancel; process teardown remains authoritative.
    /* v8 ignore next */
    if (sessionId !== undefined) {
      void agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => { /* child gone / no session */ })
    }
  }
  const onAbort = (): void => { requestCancel() }
  request.signal.addEventListener('abort', onAbort, { once: true })

  // Read at every return so a partial answer survives a later cancel/error.
  const collectOutput = (): readonly ContentBlock[] => fold.collect() ?? []

  // Establish the remote session before publishing a handle. Any failure owns
  // the still-private process and therefore reaps it before rejecting.
  try {
    await Promise.race([
      (async (): Promise<void> => {
        await agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          // Advertise NO optional client capabilities (no fs, no terminal): the
          // child self-serves in its own process.
          clientCapabilities: {},
        })
        startupStage = 'new-session'
        const session = await agent.request(methods.agent.session.new, { cwd: spec.cwd, mcpServers: [] })
        const returnedSessionId: unknown = Reflect.get(session, 'sessionId')
        if (typeof returnedSessionId !== 'string') {
          throw new AcpRunFailure(
            { stage: 'new-session', category: 'protocol' },
            new Error('ACP child published without a session id'),
            spec,
          )
        }
        if (guard !== undefined) checkConfig(session.configOptions, guard)
        if (flags.violation !== undefined) throw flags.violation
        sessionId = returnedSessionId
        /* v8 ignore next -- cancelSettled wins the startup race before this post-response guard can settle it. */
        if (flags.cancelled) throw new Error('subagent cancelled before the ACP session started')
      })(),
      processRejected,
      violated.promise,
      cancelSettled.then((): never => { throw new Error('subagent cancelled before the ACP session started') }),
    ])
  } catch (rejection: unknown) {
    // Terminating the child for a violation also breaks its transport; the violation is the reason.
    const error = flags.violation ?? (isAuthRequired(rejection)
      ? new AcpRunFailure({ stage: startupStage, category: 'authentication' }, rejection, spec)
      : rejection)
    request.signal.removeEventListener('abort', onAbort)
    const cancelledBeforeCleanup = flags.cancelled
    // A child closing its protocol stream can precede whole-range exit
    // observation. Local cancellation does not need the discarded startup
    // classification; other failures use the configured process grace.
    const observedOutcome = !cancelledBeforeCleanup && !(error instanceof AcpRunFailure)
      ? await observeProcessOutcome()
      : undefined
    const failure = error instanceof AcpRunFailure
      ? error
      : startupFailure(error, startupStage, observedOutcome, spec)
    const startup = cancelledBeforeCleanup
      ? { kind: 'cancelled' } as const
      : { kind: 'failed', failure } as const
    if (startup.kind === 'cancelled') {
      // Local cancellation owns the startup outcome; only cleanup failure is
      // reported below when teardown itself rejects.
    } else {
      reportFailure(spec, error instanceof AcpRunFailure
        ? error.cause
        : processFailure ?? error, failure)
    }
    try {
      await disposeProcess()
    } catch (cleanupError: unknown) {
      const cleanupFailure = new AcpRunFailure({
        stage: 'teardown',
        category: processOutcome === undefined ? 'unknown' : 'process-exit',
        ...(processOutcome === undefined ? {} : { outcome: processOutcome }),
      }, cleanupError, spec)
      reportFailure(spec, cleanupError, cleanupFailure)
      if (startup.kind === 'cancelled') {
        throw new AggregateError([cleanupFailure], cleanupFailure.message)
      }
      throw new AggregateError(
        [startup.failure, cleanupFailure],
        `${startup.failure.message}; ${cleanupFailure.message}`,
      )
    }
    if (startup.kind === 'cancelled') {
      throw new Error('subagent request was aborted before the ACP child started')
    }
    throw startup.failure
  }
  // The startup transaction validates the returned id before it can fulfill.
  // This assertion carries that cross-closure invariant into TypeScript.
  /* v8 ignore next */
  if (sessionId === undefined) throw new Error('unreachable: ACP startup fulfilled without a session id')
  const remoteSessionId = sessionId

  const promptFailureFacts = async (error: unknown): Promise<AcpFailureFacts> => {
    if (flags.violation !== undefined) return flags.violation.facts
    if (isAuthRequired(error)) return { stage: 'prompt', category: 'authentication' }
    const outcome = await observeProcessOutcome(request.signal)
    return outcome === undefined
      ? { stage: 'prompt', category: 'transport' }
      : { stage: 'process', category: 'process-exit', outcome }
  }
  let diagnostic: string | undefined
  const result: Promise<SubagentResult> = settleRunResult({
    attempt: async (): Promise<SubagentResult> => {
      try {
        flags.prompted = true
        const promptResult = await Promise.race([
          agent.request(methods.agent.session.prompt, {
            sessionId: remoteSessionId,
            prompt: toAcpPrompt(request.prompt),
          }).then((answer) => {
            // A breach read before this point settles the race first; a later one reaches the Host log only.
            flags.answered = true
            return answer
          }),
          violated.promise,
          cancelSettled.then((): never => { throw new Error('subagent cancelled while the ACP prompt was running') }),
        ])
        const stopReason = acpStopReason(promptResult.stopReason)
        diagnostic = terminalFailure(promptResult.stopReason, latestPermission, spec)
        // The prompt answer's usage is unstable in ACP and covers the whole child session, which holds this one prompt.
        const usage = promptUsage(promptResult.usage)
        return {
          output: collectOutput(),
          ...(diagnostic === undefined ? {} : { diagnostic }),
          stopReason,
          ...(usage === undefined ? {} : { usage }),
        }
      } catch (error: unknown) {
        if (!flags.cancelled) {
          const facts = await promptFailureFacts(error)
          diagnostic = diagnosticText(facts, spec, latestPermission)
          if (guard !== undefined) throw flags.violation ?? new AcpRunFailure(facts, processFailure ?? error, spec)
        }
        throw processFailure ?? error
      }
    },
    collectOutput,
    collectDiagnostic: () => diagnostic,
    cancelled: () => flags.cancelled,
    onError: spec.onError,
    signal: request.signal,
    onAbort,
  })

  return subprocessRunHandle({
    id,
    result,
    signal: request.signal,
    onAbort,
    requestCancel,
    teardown: async () => {
      try {
        // ACP normally quiesces from stdin EOF, including the final flush, so
        // this backend uses a wider EOF grace before process termination.
        await disposeProcess()
      } catch (error: unknown) {
        const failure = new AcpRunFailure({
          stage: 'teardown',
          category: processOutcome === undefined ? 'unknown' : 'process-exit',
          ...(processOutcome === undefined ? {} : { outcome: processOutcome }),
        }, error, spec)
        reportFailure(spec, error, failure)
        throw failure
      }
    },
  })
}
