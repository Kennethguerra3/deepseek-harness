/**
 * Minimal Codex app-server 0.153.4 protocol adapter. The shared JSON-RPC
 * transport owns framing and request correlation; this module owns only the
 * product methods, current thread/turn association, unattended approval
 * responses, and terminal-answer selection.
 *
 * @module @deepseek-ai/dsh-subagent-codex/wire
 */

import type { Readable, Writable } from 'node:stream'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SubagentResult, SubagentUsage } from '@deepseek-ai/dsh-subagent'
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'
import type { CodexPermissionMode } from './run.ts'

type JsonObject = Record<string, unknown>

/** How a wire answers the app-server: a Profile permission mode, or `read-only` for a model route. */
export type CodexWireMode = CodexPermissionMode | 'read-only'

/**
 * What ended a `read-only` run: `thread/start` did not report the read-only sandbox without network access and the
 * `never` approval policy, the app-server asked for an approval, or the turn started an item that changes files or
 * reaches past Codex's sandbox.
 */
export type CodexReadOnlyBreach =
  | 'unconfirmed-sandbox'
  | 'approval-request'
  | 'file-change'
  | 'mcp-tool'
  | 'dynamic-tool'
  | 'subagent'
  | 'web-search'
  | 'image-generation'

/** Product facts owned by the Codex wire after publication. */
export interface CodexWireFailureFacts {
  readonly stage: 'turn-start' | 'turn'
  readonly category:
    | 'limit'
    | 'access-policy'
    | 'service'
    | 'transport'
    | 'product-error'
    | 'invalid-result'
    | 'read-only'
    | 'unknown'
  readonly httpStatus?: number | undefined
  /** What broke the read-only mode; present only with the `read-only` category. */
  readonly breach?: CodexReadOnlyBreach | undefined
}

const THREAD_PERMISSION_PARAMS: Readonly<Record<CodexWireMode, JsonObject>> = {
  never: { approvalPolicy: 'never' },
  'approve-for-me': {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review',
    sandbox: 'workspace-write',
  },
  'dangerously-bypass-approvals-and-sandbox': {
    approvalPolicy: 'never',
    sandbox: 'danger-full-access',
  },
  'read-only': {
    approvalPolicy: 'never',
    sandbox: 'read-only',
  },
}

/** Item types that change files or reach past Codex's sandbox; one that starts ends a `read-only` run. */
const READ_ONLY_FORBIDDEN_ITEMS: ReadonlyMap<unknown, CodexReadOnlyBreach> = new Map([
  ['fileChange', 'file-change'],
  ['mcpToolCall', 'mcp-tool'],
  ['dynamicToolCall', 'dynamic-tool'],
  ['collabAgentToolCall', 'subagent'],
  ['webSearch', 'web-search'],
  ['imageGeneration', 'image-generation'],
])

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function object(value: unknown, label: string): JsonObject {
  if (!isObject(value)) {
    throw new Error(`subagent-codex: app-server returned invalid ${label}`)
  }
  return value
}

/** Whether a `thread/start` response reports the `never` approval policy and the read-only sandbox without network. */
function confirmsReadOnly(response: JsonObject): boolean {
  const sandbox = response.sandbox
  if (response.approvalPolicy !== 'never' || !isObject(sandbox)) return false
  return sandbox.type === 'readOnly' && sandbox.networkAccess !== true && sandbox.networkAccess !== 'enabled'
}

/**
 * One count of a `tokenUsage.total`, when it is a token count.
 * @param value - the reported value.
 * @returns the value when it is a non-negative safe integer, or undefined, so the caller keeps the previous count.
 */
function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`subagent-codex: app-server returned invalid ${label}`)
  }
  return value
}

function unattendedDecision(params: JsonObject): 'cancel' | 'decline' {
  const available = params.availableDecisions
  if (available === undefined || available === null) return 'decline'
  if (Array.isArray(available)) {
    if (available.includes('cancel')) return 'cancel'
    if (available.includes('decline')) return 'decline'
  }
  throw new Error('subagent-codex: app-server offered no unattended approval decision')
}

function numericHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= 65_535
    ? value
    : undefined
}

interface ParsedFailureInfo {
  readonly category: CodexWireFailureFacts['category']
  readonly httpStatus?: number | undefined
  readonly maxTokens?: true
  readonly sandboxFailure?: true
  /** The product named a cause that a missing sign-in cannot produce. */
  readonly signInRuledOut?: true
}

function objectFailureInfo(value: JsonObject): ParsedFailureInfo {
  const keys = Object.keys(value)
  const category = keys[0]
  if (keys.length !== 1 || category === undefined) {
    return { category: 'unknown' }
  }
  const detail = value[category]
  if (detail === null || typeof detail !== 'object' || Array.isArray(detail)) {
    return { category: 'unknown' }
  }
  const fields = detail as JsonObject
  switch (category) {
    case 'httpConnectionFailed':
    case 'responseStreamConnectionFailed':
    case 'responseStreamDisconnected':
    case 'responseTooManyFailedAttempts':
    {
      const httpStatus = numericHttpStatus(fields.httpStatusCode)
      return httpStatus === undefined
        ? { category: 'transport' }
        : { category: 'transport', httpStatus }
    }
    case 'activeTurnNotSteerable':
      return { category: 'product-error' }
    default:
      return { category: 'unknown' }
  }
}

function failureInfo(turn: JsonObject): ParsedFailureInfo {
  if (turn.status !== 'failed') return { category: 'unknown' }
  const error = turn.error
  if (error === null || typeof error !== 'object' || Array.isArray(error)) {
    return { category: 'unknown' }
  }
  const info = (error as JsonObject).codexErrorInfo
  if (typeof info === 'string') {
    switch (info) {
      case 'contextWindowExceeded':
        return { category: 'limit', maxTokens: true, signInRuledOut: true }
      case 'sessionBudgetExceeded':
      case 'usageLimitExceeded':
        return { category: 'limit', signInRuledOut: true }
      case 'serverOverloaded':
      case 'internalServerError':
        return { category: 'service', signInRuledOut: true }
      case 'cyberPolicy':
      case 'misalignmentPolicyViolation':
        return { category: 'access-policy', signInRuledOut: true }
      case 'unauthorized':
        return { category: 'access-policy' }
      case 'badRequest':
      case 'threadRollbackFailed':
      case 'other':
        return { category: 'product-error' }
      case 'sandboxError':
        return { category: 'access-policy', sandboxFailure: true, signInRuledOut: true }
      default:
        return { category: 'unknown' }
    }
  }
  return info !== null && typeof info === 'object' && !Array.isArray(info)
    ? objectFailureInfo(info as JsonObject)
    : { category: 'unknown' }
}

function unattendedDiagnostic(
  mode: CodexWireMode,
  request: 'command approval' | 'file approval' | 'permission grant' | 'user input' | 'MCP elicitation' | 'command execution' | 'file change' | 'sandbox execution',
  decision: 'cancelled' | 'declined' | 'denied' | 'empty response' | 'failed',
  reason: string,
): string {
  return `Codex unattended decision (mode: ${mode}; request: ${request}; decision: ${decision}): ${reason}`
}

function thrown(value: unknown): Error {
  /* v8 ignore next -- typed protocol and stream failures reject with Error. */
  return value instanceof Error ? value : new Error(String(value))
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(`subagent-codex: app-server request aborted: ${errorMessage(signal.reason)}`)
}

async function raceAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void pending.catch(() => {})
    throw abortError(signal)
  }
  let rejectAbort!: (error: Error) => void
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
  const onAbort = (): void => { rejectAbort(abortError(signal)) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([pending, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * One app-server connection and its single ephemeral thread/turn.
 *
 * The class deliberately exposes no generic request surface. Supporting
 * another product method must first become part of the provider contract.
 */
export class CodexAppServerWire {
  private readonly transport: JsonRpcLineTransport
  private readonly fatal = Promise.withResolvers<never>()
  private threadId: string | undefined
  private turnId: string | undefined
  private pendingTurnId: string | undefined
  private turnCompleted: PromiseWithResolvers<{
    readonly params: JsonObject
    readonly order: number
  }> | undefined
  private readonly earlyTurnNotifications: Array<{
    readonly method: string
    readonly params: JsonObject
    readonly order: number
  }> = []
  private lastFinalAnswer: string | undefined
  private lastPartialAnswer: string | undefined
  private lastUnphasedAnswer: string | undefined
  private diagnostic: string | undefined
  private failure: CodexWireFailureFacts | undefined
  private failureRulesOutSignIn = false
  private diagnosticOrder = 0
  private observationOrder = 0
  private pendingDiagnostic: {
    readonly order: number
    readonly request: Parameters<typeof unattendedDiagnostic>[1]
    readonly decision: Parameters<typeof unattendedDiagnostic>[2]
    readonly reason: string
  } | undefined
  private inputEnded = false
  private terminalObserved = false
  private closed = false
  private breach: CodexReadOnlyBreach | undefined
  /** The latest cumulative token counts the app-server reported for this thread. */
  private usage: SubagentUsage | undefined
  /** Answer text handed out so far, by the id of each agent message that may hold answer text. */
  private readonly answerItems = new Map<string, string>()
  private lastAnswerItem: string | undefined

  /**
   * @param input - the app-server's standard output.
   * @param output - the app-server's standard input.
   * @param permissionMode - how the thread answers approvals and which sandbox it asks for.
   * @param model - native model for `thread/start`; omitted to keep Codex's own setting.
   * @param onAnswerText - receives the run's answer text while Codex writes it: each agent message that is not
   * `commentary`, in order, with a blank line between two messages. Text that Codex sends after a read-only breach is
   * left out.
   */
  constructor(
    private readonly input: Readable,
    output: Writable,
    private readonly permissionMode: CodexWireMode,
    private readonly model?: string,
    private readonly onAnswerText?: (text: string) => void,
  ) {
    this.transport = new JsonRpcLineTransport(input, output)
    // Fatal protocol state can arrive after the current guarded operation has
    // already settled. Keep the shared rejection observed without inserting
    // another promise-adoption hop into active races.
    void this.fatal.promise.catch(() => {})
    this.transport.onRequest((method, params) => this.handleServerRequest(method, params))
    this.transport.onNotification((method, params) => {
      try {
        this.handleNotification(method, params)
      } catch (error: unknown) {
        this.fail(thrown(error))
      }
    })
    this.input.on('error', this.onInputError)
    this.input.on('end', this.onInputEnd)
    // Pipe errors can race protocol closure and process teardown. Retain both
    // error listeners for the lifetime of their per-run streams so no late
    // EPIPE or read failure becomes an unhandled EventEmitter error.
    output.on('error', this.onOutputError)
  }

  /** Start reading app-server frames. */
  start(): void {
    this.transport.start()
  }

  /**
   * Whether protocol output ended before a terminal turn notification.
   * @returns `true` only for an early protocol close without a terminal turn.
   */
  endedBeforeTerminal(): boolean {
    return this.inputEnded && !this.terminalObserved
  }

  /**
   * Perform the required app-server initialize/initialized handshake.
   * @param signal - unpublished-start cancellation.
   */
  async initialize(signal: AbortSignal): Promise<void> {
    object(await this.guarded(this.transport.request('initialize', {
      clientInfo: {
        name: 'deepseek-harness',
        title: 'DeepSeek Harness',
        version: '0.0.1',
      },
      capabilities: {
        experimentalApi: false,
        requestAttestation: false,
      },
    }, signal), signal), 'initialize response')
    this.transport.notify('initialized')
    await this.guarded(this.transport.flush(), signal)
  }

  /**
   * Create the run's private ephemeral thread and retain its identity.
   * @param cwd - selected child working directory.
   * @param signal - unpublished-start cancellation.
   */
  async startThread(cwd: string, signal: AbortSignal): Promise<void> {
    const response = object(await this.guarded(this.transport.request('thread/start', {
      cwd,
      ephemeral: true,
      ...this.model === undefined ? {} : { model: this.model },
      ...THREAD_PERMISSION_PARAMS[this.permissionMode],
    }, signal), signal), 'thread/start response')
    const thread = object(response.thread, 'thread/start thread')
    const id = string(thread.id, 'thread/start thread id')
    if (thread.ephemeral !== true) {
      throw new Error('subagent-codex: app-server did not create an ephemeral thread')
    }
    if (this.permissionMode === 'read-only' && !confirmsReadOnly(response)) {
      this.breach = 'unconfirmed-sandbox'
      throw /* plain-error: run.ts wraps every wire failure in a CodexRunFailure with fixed facts. */ new Error(
        'subagent-codex: app-server did not confirm the read-only sandbox and approval policy',
      )
    }
    this.threadId = id
  }

  /**
   * Submit the one text-only task and wait for this thread/turn's authoritative
   * terminal notification.
   * @param texts - already validated task text blocks.
   * @param signal - local cancellation for the published run.
   * @returns the shared subagent result.
   */
  async runTurn(
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<SubagentResult> {
    const completion = Promise.withResolvers<{
      readonly params: JsonObject
      readonly order: number
    }>()
    this.turnCompleted = completion
    const threadId = this.threadId as string
    try {
      const response = object(await this.guarded(this.transport.request('turn/start', {
        threadId,
        input: texts.map(text => ({ type: 'text', text, text_elements: [] })),
      }, signal), signal), 'turn/start response')
      const turn = object(response.turn, 'turn/start turn')
      this.commitTurnId(string(turn.id, 'turn/start turn id'))
    } catch (error: unknown) {
      this.recordFailure(this.unclassifiedFailure('turn-start'))
      throw error
    }

    let completed: {
      readonly params: JsonObject
      readonly order: number
    }
    let terminal: JsonObject
    try {
      completed = await this.guarded(completion.promise, signal)
      terminal = object(completed.params.turn, 'turn/completed turn')
    } catch (error: unknown) {
      this.recordFailure(this.unclassifiedFailure('turn'))
      throw error
    }
    const status = terminal.status
    if (status !== 'completed') {
      const parsed = failureInfo(terminal)
      this.failureRulesOutSignIn = parsed.signInRuledOut === true
      this.recordFailure(parsed.httpStatus === undefined
        ? { stage: 'turn', category: parsed.category }
        : {
          stage: 'turn',
          category: parsed.category,
          httpStatus: parsed.httpStatus,
        })
      if (parsed.sandboxFailure) {
        this.recordDiagnostic(
          'sandbox execution',
          'failed',
          'Codex reported a sandbox failure',
          completed.order,
        )
      }
      if (parsed.maxTokens) {
        return { output: this.collectOutput(), stopReason: 'max-tokens', ...this.usageField() }
      }
      const detail = status === 'failed' ? `: ${parsed.category}` : ''
      throw new Error(`subagent-codex: Codex turn ended with status ${String(status)}${detail}`)
    }
    const output = this.collectOutput()
    if (output.length === 0) {
      this.recordFailure({ stage: 'turn', category: 'invalid-result' })
      throw new Error('subagent-codex: Codex completed without an answer')
    }
    return { output, stopReason: 'completed', ...this.usageField() }
  }

  /** The result field that carries the reported counts, when the app-server reported any. */
  private usageField(): Pick<SubagentResult, 'usage'> {
    return this.usage === undefined ? {} : { usage: this.usage }
  }

  /**
   * Best-effort remote cancellation. Local settlement and process teardown
   * remain authoritative when the child no longer accepts protocol requests.
   */
  interrupt(): void {
    if (this.threadId === undefined || this.turnId === undefined || this.closed) return
    void this.transport.request('turn/interrupt', {
      threadId: this.threadId,
      turnId: this.turnId,
    }).catch(() => {})
  }

  /**
   * The best non-commentary answer observed so far, preserving exact bytes:
   * the latest `final_answer`, else the latest `partial_answer`, else the
   * latest nullable-phase message.
   * @returns the selected text block, if any.
   */
  collectOutput(): ContentBlock[] {
    const selected = this.lastFinalAnswer ?? this.lastPartialAnswer ?? this.lastUnphasedAnswer
    return selected !== undefined && selected.trim().length > 0
      ? [{ type: 'text', text: selected }]
      : []
  }

  /**
   * The latest safe unattended permission fact observed for this run.
   * @returns provider-authored diagnostic text, when one was observed.
   */
  collectDiagnostic(): string | undefined {
    return this.diagnostic
  }

  /**
   * The structured failure fact observed for this published turn.
   * Call only after a non-completed return or rejection from {@link runTurn}.
   * @returns the fixed stage/category pair and optional HTTP status.
   */
  collectFailure(): CodexWireFailureFacts {
    return this.failure as CodexWireFailureFacts
  }

  /**
   * Whether the failed turn named a cause other than a missing sign-in: a limit, the service, a content policy, or the
   * sandbox. An unauthorized request shares its public category with the last two, so the category alone cannot tell.
   * @returns false before a turn fails and for every cause a missing sign-in could produce.
   */
  signInRuledOut(): boolean {
    return this.failureRulesOutSignIn
  }

  /**
   * What broke the `read-only` mode of this run.
   * @returns the first breach; undefined in every other mode and while the run keeps to read-only.
   */
  readOnlyBreach(): CodexReadOnlyBreach | undefined {
    return this.breach
  }

  /**
   * Token counts of the run's thread: the latest cumulative `total` that `thread/tokenUsage/updated` reported. The
   * thread is ephemeral and runs one turn, so its total is the run's. Codex counts cached prompt tokens inside
   * `inputTokens`.
   * @returns the reported input and output counts, or undefined when the app-server reported none.
   */
  collectUsage(): SubagentUsage | undefined {
    return this.usage
  }

  /** Detach JSON-RPC listeners and reject outstanding requests. Idempotent. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.input.off('end', this.onInputEnd)
    this.transport.close()
  }

  private async guarded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
    const withFatal = Promise.race([this.fatal.promise, pending])
    return raceAbort(withFatal, signal)
  }

  private fail(error: Error): void {
    this.fatal.reject(error)
  }

  /** End a `read-only` run: the first breach stays recorded, and every guarded operation rejects. */
  private breakReadOnly(breach: CodexReadOnlyBreach): void {
    this.breach ??= breach
    this.fail(/* plain-error: run.ts wraps every wire failure in a CodexRunFailure with fixed facts. */ new Error(
      `subagent-codex: the read-only run ended after a breach of its mode: ${this.breach}`,
    ))
  }

  /** In `read-only` mode, a request for approval means the app-server does not apply the `never` policy. */
  private refuseApprovalInReadOnly(): void {
    if (this.permissionMode === 'read-only') this.breakReadOnly('approval-request')
  }

  /**
   * End a `read-only` run on an item that changes files or reaches past Codex's sandbox.
   * @returns whether the item ended the run.
   */
  private breaksReadOnly(item: JsonObject): boolean {
    const breach = READ_ONLY_FORBIDDEN_ITEMS.get(item.type)
    if (this.permissionMode !== 'read-only' || breach === undefined) return false
    this.breakReadOnly(breach)
    return true
  }

  /** The facts of a turn failure that no terminal turn status classified. */
  private unclassifiedFailure(stage: CodexWireFailureFacts['stage']): CodexWireFailureFacts {
    return this.breach === undefined
      ? { stage, category: 'unknown' }
      : { stage, category: 'read-only', breach: this.breach }
  }

  /**
   * Whether a turn-scoped notification belongs to this run's turn. While `turn/start` is unanswered, a notification of
   * the pending turn is queued and handled again once the turn id is known.
   */
  private inCurrentTurn(method: string, params: JsonObject): boolean {
    const threadId = string(params.threadId, `${method} thread id`)
    if (threadId !== this.threadId) return false
    const id = string(params.turnId, `${method} turn id`)
    if (this.turnId !== undefined) return id === this.turnId
    if (this.turnCompleted !== undefined) {
      this.observePendingTurnId(id)
      this.earlyTurnNotifications.push({
        method,
        params,
        order: this.nextObservationOrder(),
      })
    }
    return false
  }

  /**
   * Hand out a piece of answer text of one agent message.
   * @param sink - the answer text receiver.
   * @param itemId - the agent message.
   * @param text - text that follows what this message already handed out.
   */
  private emitAnswer(sink: (text: string) => void, itemId: string, text: string): void {
    if (text.length === 0 || this.breach !== undefined) return
    const separator = this.lastAnswerItem === undefined || this.lastAnswerItem === itemId ? '' : '\n\n'
    this.lastAnswerItem = itemId
    this.answerItems.set(itemId, `${this.answerItems.get(itemId) ?? ''}${text}`)
    sink(`${separator}${text}`)
  }

  /** Hand out what a completed answer message adds to its streamed text; text that differs cannot be taken back. */
  private completeAnswer(sink: (text: string) => void, item: JsonObject, text: string): void {
    const id = string(item.id, 'item/completed agent message id')
    const streamed = this.answerItems.get(id) ?? ''
    if (text.startsWith(streamed)) this.emitAnswer(sink, id, text.slice(streamed.length))
  }

  private readonly onInputError = (error: Error): void => {
    this.fail(error)
  }

  private readonly onOutputError = (error: Error): void => {
    this.fail(error)
  }

  private readonly onInputEnd = (): void => {
    this.inputEnded = true
    this.fail(new Error('subagent-codex: app-server protocol stream closed'))
  }

  private observePendingTurnId(id: string): void {
    if (this.turnCompleted === undefined) {
      throw new Error('subagent-codex: app-server referenced a turn before turn/start')
    }
    if (this.pendingTurnId !== undefined && this.pendingTurnId !== id) {
      throw new Error('subagent-codex: app-server referenced conflicting turns')
    }
    this.pendingTurnId = id
  }

  private commitTurnId(id: string): void {
    if (this.pendingTurnId !== undefined && this.pendingTurnId !== id) {
      throw new Error('subagent-codex: turn/start response did not match the active turn')
    }
    this.turnId = id
    const pendingDiagnostic = this.pendingDiagnostic
    this.pendingDiagnostic = undefined
    if (pendingDiagnostic !== undefined) {
      this.recordDiagnostic(
        pendingDiagnostic.request,
        pendingDiagnostic.decision,
        pendingDiagnostic.reason,
        pendingDiagnostic.order,
      )
    }
    const notifications = this.earlyTurnNotifications.splice(0)
    for (const notification of notifications) {
      this.handleNotification(
        notification.method,
        notification.params,
        notification.order,
      )
    }
  }

  /**
   * Validate the request's thread and turn association.
   * @returns `true` when the matching turn is still provisional, so the caller
   * defers its diagnostic until `commitTurnId()`.
   */
  private validateRunIds(
    params: JsonObject,
    nullableTurn = false,
  ): boolean {
    if (params.threadId !== this.threadId) {
      throw new Error('subagent-codex: app-server request referenced another thread')
    }
    if (nullableTurn && params.turnId === null) return false
    const id = string(params.turnId, 'server request turn id')
    if (this.turnId === undefined) {
      this.observePendingTurnId(id)
      return true
    }
    if (id !== this.turnId) {
      throw new Error('subagent-codex: app-server request referenced another turn')
    }
    return false
  }

  private recordRequestDiagnostic(
    provisional: boolean,
    request: Parameters<typeof unattendedDiagnostic>[1],
    decision: Parameters<typeof unattendedDiagnostic>[2],
    reason: string,
  ): void {
    const order = this.nextObservationOrder()
    if (provisional) {
      this.pendingDiagnostic = {
        order,
        request,
        decision,
        reason,
      }
      return
    }
    this.recordDiagnostic(request, decision, reason, order)
  }

  private recordDiagnostic(
    request: Parameters<typeof unattendedDiagnostic>[1],
    decision: Parameters<typeof unattendedDiagnostic>[2],
    reason: string,
    order = this.nextObservationOrder(),
  ): void {
    if (order < this.diagnosticOrder) return
    this.diagnosticOrder = order
    this.diagnostic = unattendedDiagnostic(
      this.permissionMode,
      request,
      decision,
      reason,
    )
  }

  private recordFailure(facts: CodexWireFailureFacts): void {
    this.failure = facts
  }

  /**
   * Keep the cumulative counts of this run's thread, field by field. Usage is observation only: a notification for
   * another thread leaves the counts unchanged, a count that is not a non-negative safe integer keeps that count's
   * previous value, and neither fails the run.
   */
  private observeUsage(params: JsonObject): void {
    const tokenUsage = params.tokenUsage
    if (params.threadId !== this.threadId || !isObject(tokenUsage)) return
    const total = tokenUsage.total
    if (!isObject(total)) return
    // Each count keeps its previous value when this notification does not carry a valid one.
    const inputTokens = tokenCount(total.inputTokens) ?? this.usage?.inputTokens
    const outputTokens = tokenCount(total.outputTokens) ?? this.usage?.outputTokens
    const usage: SubagentUsage = {
      ...inputTokens === undefined ? {} : { inputTokens },
      ...outputTokens === undefined ? {} : { outputTokens },
    }
    this.usage = Object.keys(usage).length === 0 ? undefined : usage
  }

  private nextObservationOrder(): number {
    this.observationOrder += 1
    return this.observationOrder
  }

  private recordDeclinedItem(item: JsonObject, order?: number): boolean {
    if (item.type === 'commandExecution' && item.status === 'declined') {
      this.recordDiagnostic(
        'command execution',
        'declined',
        'Codex declined the command under the selected permission mode',
        order,
      )
      return true
    }
    if (item.type === 'fileChange' && item.status === 'declined') {
      this.recordDiagnostic(
        'file change',
        'declined',
        'Codex declined the file change under the selected permission mode',
        order,
      )
      return true
    }
    return false
  }

  private handleServerRequest(method: string, params: JsonObject): Promise<unknown> {
    try {
      switch (method) {
        case 'item/commandExecution/requestApproval':
        {
          const provisional = this.validateRunIds(params)
          const decision = unattendedDecision(params)
          this.recordRequestDiagnostic(
            provisional,
            'command approval',
            decision === 'cancel' ? 'cancelled' : 'declined',
            'the provider does not grant interactive approval',
          )
          this.refuseApprovalInReadOnly()
          return Promise.resolve({ decision })
        }
        case 'item/fileChange/requestApproval':
        {
          const provisional = this.validateRunIds(params)
          const decision = unattendedDecision(params)
          this.recordRequestDiagnostic(
            provisional,
            'file approval',
            decision === 'cancel' ? 'cancelled' : 'declined',
            'the provider does not grant interactive approval',
          )
          this.refuseApprovalInReadOnly()
          return Promise.resolve({ decision })
        }
        case 'item/permissions/requestApproval':
          this.recordRequestDiagnostic(
            this.validateRunIds(params),
            'permission grant',
            'denied',
            'the provider grants no additional turn permissions',
          )
          this.refuseApprovalInReadOnly()
          return Promise.resolve({ permissions: {}, scope: 'turn' })
        case 'item/tool/requestUserInput':
          this.recordRequestDiagnostic(
            this.validateRunIds(params),
            'user input',
            'empty response',
            'the provider does not collect interactive answers',
          )
          return Promise.resolve({ answers: {} })
        case 'mcpServer/elicitation/request':
          this.recordRequestDiagnostic(
            this.validateRunIds(params, true),
            'MCP elicitation',
            'declined',
            'the provider does not collect interactive MCP input',
          )
          return Promise.resolve({ action: 'decline', content: null, _meta: null })
        default:
          throw new Error(`subagent-codex: unsupported app-server request ${JSON.stringify(method)}`)
      }
    } catch (error: unknown) {
      const normalized = thrown(error)
      this.fail(normalized)
      return Promise.reject(normalized)
    }
  }

  private handleNotification(
    method: string,
    params: JsonObject,
    order?: number,
  ): void {
    if (method === 'turn/started') {
      const threadId = string(params.threadId, 'turn/started thread id')
      if (threadId !== this.threadId) return
      const turn = object(params.turn, 'turn/started turn')
      if (this.turnCompleted !== undefined && this.turnId === undefined) {
        this.observePendingTurnId(string(turn.id, 'turn/started turn id'))
      }
      return
    }
    if (method === 'item/started') {
      if (this.permissionMode !== 'read-only' && this.onAnswerText === undefined) return
      if (!this.inCurrentTurn(method, params)) return
      const item = object(params.item, 'item/started item')
      if (this.breaksReadOnly(item)) return
      if (this.onAnswerText !== undefined && item.type === 'agentMessage' && item.phase !== 'commentary') {
        this.answerItems.set(string(item.id, 'item/started agent message id'), '')
      }
      return
    }
    if (method === 'item/agentMessage/delta') {
      const sink = this.onAnswerText
      if (sink === undefined || !this.inCurrentTurn(method, params)) return
      const itemId = string(params.itemId, 'item/agentMessage/delta item id')
      const delta = params.delta
      if (typeof delta !== 'string') {
        throw /* plain-error: run.ts wraps every wire failure in a CodexRunFailure with fixed facts. */ new Error(
          'subagent-codex: app-server returned an invalid agent message delta',
        )
      }
      if (this.answerItems.has(itemId)) this.emitAnswer(sink, itemId, delta)
      return
    }
    if (method === 'item/completed') {
      if (!this.inCurrentTurn(method, params)) return
      const item = object(params.item, 'item/completed item')
      if (this.breaksReadOnly(item)) return
      if (this.recordDeclinedItem(item, order)) return
      if (item.type !== 'agentMessage') return
      const text = typeof item.text === 'string'
        ? item.text
        : (() => { throw new Error('subagent-codex: app-server returned an invalid agent message') })()
      if (item.phase === 'final_answer') {
        this.lastFinalAnswer = text
      } else if (item.phase === 'partial_answer') {
        // `MessagePhase::PartialAnswer` (openai/codex codex-rs/protocol/src/models.rs,
        // app-server 0.162+): stable answer text that later assistant output
        // or tool calls may follow; it outranks only unphased text.
        this.lastPartialAnswer = text
      } else if (item.phase === null) {
        this.lastUnphasedAnswer = text
      } else if (item.phase !== 'commentary') {
        throw new Error(`subagent-codex: app-server returned an unknown agent message phase ${JSON.stringify(item.phase)}`)
      }
      const sink = this.onAnswerText
      if (sink !== undefined && item.phase !== 'commentary') this.completeAnswer(sink, item, text)
      return
    }
    if (method === 'thread/tokenUsage/updated') {
      this.observeUsage(params)
      return
    }
    if (method !== 'turn/completed') return
    const threadId = string(params.threadId, 'turn/completed thread id')
    if (threadId !== this.threadId) return
    const turn = object(params.turn, 'turn/completed turn')
    const id = string(turn.id, 'turn/completed turn id')
    const turnCompleted = this.turnCompleted
    if (turnCompleted === undefined) return
    if (this.turnId === undefined) {
      this.observePendingTurnId(id)
      this.earlyTurnNotifications.push({
        method,
        params,
        order: this.nextObservationOrder(),
      })
      return
    }
    if (id !== this.turnId) return
    this.terminalObserved = true
    if (!['completed', 'interrupted', 'failed'].includes(String(turn.status))) {
      throw new Error(`subagent-codex: app-server returned invalid terminal turn status ${String(turn.status)}`)
    }
    turnCompleted.resolve({
      params,
      order: order ?? this.nextObservationOrder(),
    })
  }
}
