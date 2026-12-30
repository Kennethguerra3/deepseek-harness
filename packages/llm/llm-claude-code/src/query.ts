/**
 * One Claude Code process per operation, started through the official Agent SDK: a model turn that ends at the
 * first response, or a discovery that reads the CLI's model list and account without a model request. The CLI
 * authenticates itself; this module never reads, receives, or forwards a credential. Every operation has a time
 * limit and returns only after its process has exited.
 */
import type {
  AccountInfo, EffortLevel, ModelInfo, Options, SDKMessage, SDKRateLimitInfo, SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { deadline, idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { IdleWatchdog } from '@deepseek-ai/dsh-timeout'
import type { ResolvedConfig } from './config.ts'
import { childEnvironment } from './environment.ts'
import { transportFailure } from './failure.ts'
import { endProcess } from './process.ts'
import type { ClaudeCodeProcesses } from './process.ts'
import { renderPrompt } from './prompt.ts'
import { translateClaudeCodeStream } from './stream.ts'
import { indexToolNames, TOOL_SERVER } from './tool-names.ts'
import { createToolServer } from './tools.ts'

/** What Claude Code reports about itself without a model request. */
export interface ClaudeCodeDiscovery {
  /** Models the signed-in account can select. */
  readonly models: readonly ModelInfo[]
  /** Account the CLI is signed in to; every field is absent when it is signed out. */
  readonly account: AccountInfo
}

/** The part of an Agent SDK `Query` this route uses. */
export interface ClaudeCodeQuery extends AsyncIterable<SDKMessage> {
  /** Models and account from the SDK handshake. */
  initializationResult(): Promise<ClaudeCodeDiscovery>
  /** Ask the SDK to end the CLI process. */
  close(): void
}

/** The Agent SDK entry point this route calls; tests substitute it. */
export interface ClaudeCodeSdk {
  /** `query` of `@anthropic-ai/claude-agent-sdk`. */
  query(params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }): ClaudeCodeQuery
}

/** What every operation of this route runs with. */
export interface ClaudeCodeRuntime {
  /** Agent SDK entry point. */
  readonly sdk: ClaudeCodeSdk
  /** Resolved route configuration. */
  readonly config: ResolvedConfig
  /** Owner of the CLI processes. */
  readonly processes: ClaudeCodeProcesses
  /** Aborts when the owning plugin is disposed. */
  readonly lifetime: AbortSignal
  /** Empty directory the CLI runs in, so a relative path in a prompt names nothing. */
  workDirectory(): Promise<string>
  /** Report a process that could not be closed or observed after its operation ended. */
  onTeardownFailure(error: unknown): void
  /** Keep a subscription usage limit that Claude Code reported during a request. */
  reportRateLimit(info: SDKRateLimitInfo): void
}

/** Effort levels the Agent SDK accepts, least to greatest. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly EffortLevel[]

/** Timeout code of a response that stopped sending messages. */
const STREAM_IDLE_CODE = 'CLAUDE_CODE_STREAM_IDLE'

/** Timeout code of a discovery the CLI did not answer. */
const DISCOVERY_CODE = 'CLAUDE_CODE_DISCOVERY'

/** One operation's process bookkeeping. */
interface Operation {
  readonly cwd: string
  readonly controller: AbortController
  readonly started: (handle: SubprocessHandle) => void
}

/** Options every query shares: no built-in tools, no user or project settings, no persisted session. */
function isolatedOptions(runtime: ClaudeCodeRuntime, operation: Operation, maxTokens?: number): Options {
  const { config } = runtime
  return {
    abortController: operation.controller,
    cwd: operation.cwd,
    env: childEnvironment(config.env, maxTokens),
    spawnClaudeCodeProcess: options => runtime.processes.start(options, operation.started),
    ...config.executable === undefined ? {} : { pathToClaudeCodeExecutable: config.executable },
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    plugins: [],
    skills: [],
    persistSession: false,
  }
}

/** The effort a request names, or `UNSUPPORTED_REASONING_EFFORT` when the Agent SDK has no such level. */
function effortOf(options: GenerateOptions): EffortLevel | undefined {
  if (options.reasoningEffort === undefined) return undefined
  const effort = EFFORT_LEVELS.find(level => level === options.reasoningEffort)
  if (effort === undefined) {
    throw new LlmError(`Claude Code has no reasoning effort "${options.reasoningEffort}"`, 'UNSUPPORTED_REASONING_EFFORT')
  }
  return effort
}

/** Options under which Claude Code makes one model request and runs no tool. */
function turnOptions(
  runtime: ClaudeCodeRuntime,
  operation: Operation,
  options: GenerateOptions,
  systemPrompt: string,
  adaptiveThinking: boolean,
): Options {
  if (options.temperature !== undefined) {
    throw new LlmError('The Claude Code route cannot set a temperature', 'UNSUPPORTED_OPTION')
  }
  if (options.stop !== undefined && options.stop.length > 0) {
    throw new LlmError('The Claude Code route cannot set stop sequences', 'UNSUPPORTED_OPTION')
  }
  const effort = effortOf(options)
  const tools = options.tools ?? []
  return {
    ...isolatedOptions(runtime, operation, options.maxTokens),
    model: options.model,
    systemPrompt,
    includePartialMessages: true,
    maxTurns: 1,
    permissionMode: 'default',
    // The translation closes the query at the end of the response; this refusal holds if a call is asked for first.
    canUseTool: () => Promise.resolve({
      behavior: 'deny',
      message: 'The application runs tool calls after the reply ends.',
      interrupt: true,
    }),
    ...effort === undefined ? {} : { effort },
    ...adaptiveThinking ? { thinking: { type: 'adaptive', display: runtime.config.thinkingDisplay } } : {},
    ...tools.length === 0 ? {} : { mcpServers: { [TOOL_SERVER]: createToolServer(tools) } },
  }
}

/** A controller the Agent SDK can own that aborts with `signal`, and the release of its listener. */
function following(signal: AbortSignal): { controller: AbortController; release: () => void } {
  const controller = new AbortController()
  const abort = (): void => { controller.abort(signal.reason) }
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  return { controller, release: () => { signal.removeEventListener('abort', abort) } }
}

/**
 * Wait for work that may ignore cancellation.
 * @param work - the pending result.
 * @param signal - cancellation of the wait; the work itself is not stopped.
 * @returns the result of `work`.
 * @throws the signal's reason when it aborts first; otherwise whatever `work` rejects with.
 */
export async function orAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => { aborted.reject(signal.reason) }
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([work, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Input stream that yields the one user message of a request and then ends. */
function singleMessage(content: SDKUserMessage['message']['content']): AsyncIterable<SDKUserMessage> {
  const messages: SDKUserMessage[] = [{ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }]
  const pending = messages.values()
  return { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve(pending.next()) }) }
}

/** Input stream that yields nothing and ends when `end` settles, which keeps the CLI waiting without a prompt. */
function idleInput(end: Promise<void>): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        await end
        return { done: true, value: undefined }
      },
    }),
  }
}

/** The query's messages, each awaited under the idle limit. */
async function* watched(query: ClaudeCodeQuery, watchdog: IdleWatchdog): AsyncGenerator<SDKMessage, void> {
  const iterator = query[Symbol.asyncIterator]()
  while (true) {
    const result = await watchdog.next(iterator)
    if (result.done === true) return
    yield result.value
  }
}

/** The failure of an operation that threw: its time limit, its cancellation, or what the SDK or CLI reported. */
function operationFailure(error: unknown, signal: AbortSignal, code: string, limited: string): LlmError {
  const timeout = timeoutOf(signal, code)
  if (timeout !== undefined) return new LlmError(`${limited} for ${timeout.timeoutMs}ms`, 'TIMEOUT', { cause: error })
  if (signal.aborted) return new LlmError('The Claude Code request was cancelled', 'ABORTED', { cause: error })
  return transportFailure(error)
}

/** Close the query and wait until every process it started has exited. */
async function endOperation(
  runtime: ClaudeCodeRuntime,
  query: ClaudeCodeQuery | undefined,
  children: readonly SubprocessHandle[],
): Promise<void> {
  try {
    query?.close()
  } catch (error: unknown) {
    runtime.onTeardownFailure(error)
  }
  for (const result of await Promise.allSettled(children.map(child => endProcess(child)))) {
    if (result.status === 'rejected') runtime.onTeardownFailure(result.reason)
  }
}

/**
 * Stream one model response through Claude Code.
 * @param runtime - SDK, configuration, process owner, and lifetime of the route.
 * @param options - the request, already projected for a text-only route.
 * @param adaptiveThinking - whether the model accepts the adaptive thinking option.
 * @returns the response chunks; when the generator returns, throws, or is abandoned, the CLI process has exited.
 * @throws {LlmError} `ABORTED` after cancellation, `TIMEOUT` when Claude Code stays silent past the idle limit,
 *   a translated Claude Code failure, or `TRANSPORT`.
 */
export async function* streamTurn(
  runtime: ClaudeCodeRuntime,
  options: GenerateOptions,
  adaptiveThinking: boolean,
): AsyncGenerator<StreamChunk, void> {
  const toolNames = indexToolNames(options.tools ?? [])
  const prompt = renderPrompt(options)
  const upstream = options.signal === undefined ? runtime.lifetime : AbortSignal.any([options.signal, runtime.lifetime])
  using watchdog = idleWatchdog(upstream, runtime.config.streamIdleTimeoutMs, STREAM_IDLE_CODE)
  const { controller, release } = following(watchdog.signal)
  const children: SubprocessHandle[] = []
  let query: ClaudeCodeQuery | undefined
  try {
    watchdog.signal.throwIfAborted()
    const cwd = await orAborted(runtime.workDirectory(), watchdog.signal)
    watchdog.signal.throwIfAborted()
    const operation = { cwd, controller, started: (handle: SubprocessHandle) => { children.push(handle) } }
    query = runtime.sdk.query({
      prompt: singleMessage([...prompt.content]),
      options: turnOptions(runtime, operation, options, prompt.systemPrompt, adaptiveThinking),
    })
    yield* translateClaudeCodeStream(watched(query, watchdog), toolNames, (info) => { runtime.reportRateLimit(info) })
  } catch (error: unknown) {
    throw operationFailure(error, watchdog.signal, STREAM_IDLE_CODE, 'Claude Code sent nothing')
  } finally {
    release()
    await endOperation(runtime, query, children)
  }
}

/**
 * Read the CLI's model list and account. Starts a CLI process, completes the SDK handshake, and ends it; no
 * model request is made.
 * @param runtime - SDK, configuration, process owner, and lifetime of the route.
 * @returns the models and account Claude Code reports, once the CLI process has exited.
 * @throws {LlmError} `ABORTED` after cancellation, `TIMEOUT` when the CLI does not answer within the discovery
 *   limit, or `TRANSPORT` when it cannot start or answer.
 */
export async function discover(runtime: ClaudeCodeRuntime): Promise<ClaudeCodeDiscovery> {
  using limit = deadline(runtime.lifetime, runtime.config.discoveryTimeoutMs, DISCOVERY_CODE)
  const { controller, release } = following(limit.signal)
  const end = Promise.withResolvers<void>()
  const children: SubprocessHandle[] = []
  let query: ClaudeCodeQuery | undefined
  try {
    limit.signal.throwIfAborted()
    const cwd = await orAborted(runtime.workDirectory(), limit.signal)
    limit.signal.throwIfAborted()
    const operation = { cwd, controller, started: (handle: SubprocessHandle) => { children.push(handle) } }
    query = runtime.sdk.query({ prompt: idleInput(end.promise), options: isolatedOptions(runtime, operation) })
    const { models, account } = await orAborted(query.initializationResult(), limit.signal)
    return { models, account }
  } catch (error: unknown) {
    throw operationFailure(error, limit.signal, DISCOVERY_CODE, 'Claude Code did not report its models and account')
  } finally {
    release()
    end.resolve()
    await endOperation(runtime, query, children)
  }
}
