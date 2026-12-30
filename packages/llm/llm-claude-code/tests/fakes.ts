/** Agent SDK doubles: scripted queries and the message literals a real query emits. */
import type { Options, SDKMessage, SDKPartialAssistantMessage, SDKRateLimitInfo, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { PassThrough } from 'node:stream'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { resolveConfig } from '../src/config.ts'
import type { Config } from '../src/config.ts'
import { ClaudeCodeProcesses } from '../src/process.ts'
import type { ClaudeCodeDiscovery, ClaudeCodeQuery, ClaudeCodeRuntime, ClaudeCodeSdk } from '../src/query.ts'

type StreamEvent = SDKPartialAssistantMessage['event']

/** A `stream_event` message of the main conversation. */
export function event(value: unknown, parent: string | null = null): SDKMessage {
  return { type: 'stream_event', event: value as StreamEvent, parent_tool_use_id: parent, uuid: '0-0-0-0-0', session_id: 's' }
}

/** Any other SDK message, given by its fields. */
export function message(fields: { type: string } & Record<string, unknown>): SDKMessage {
  return fields as SDKMessage
}

/** The events of a text reply that stops normally. */
export function textReply(text: string): SDKMessage[] {
  return [
    event({ type: 'message_start', message: { id: 'msg_1', usage: { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 5, cache_creation_input_tokens: 7 } } }),
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    event({ type: 'content_block_stop', index: 0 }),
    event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 11 } }),
    event({ type: 'message_stop' }),
  ]
}

/** A signed-in discovery with one effort-capable 1M model and one plain model. */
export const DISCOVERY: ClaudeCodeDiscovery = {
  models: [
    {
      value: 'default', resolvedModel: 'claude-opus-5[1m]', displayName: 'Default (recommended)', description: 'Opus 5 with 1M context',
      supportsEffort: true, supportedEffortLevels: ['low', 'high', 'max'], supportsAdaptiveThinking: true,
    },
    { value: 'haiku', displayName: 'Haiku', description: '' },
  ],
  account: { email: 'person@example.com', subscriptionType: 'Claude Max', apiProvider: 'firstParty' },
}

/** One recorded `query()` call and the state of the query it returned. */
export interface RecordedQuery {
  readonly options: Options
  readonly prompt: AsyncIterable<SDKUserMessage>
  closed: boolean
}

/** What one scripted query does. */
export interface Script {
  /** Messages the query yields; an Error is thrown at that point. */
  readonly messages?: readonly (SDKMessage | Error)[]
  /** Handshake answer, or the error it rejects with. */
  readonly discovery?: ClaudeCodeDiscovery | Error
  /** Called when the query is created; throwing fails `query()` itself. */
  readonly onCreate?: (options: Options) => void
  /** Whether the query never yields a message nor answers the handshake. */
  readonly silent?: boolean
  /** Thrown by `close()`. */
  readonly closeError?: Error
}

/**
 * An SDK whose queries follow `scripts` in call order; the last script repeats.
 * @param scripts - at least one script.
 * @returns the SDK and the record of every query it created.
 */
export function fakeSdk(...scripts: Script[]): { sdk: ClaudeCodeSdk; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = []
  const sdk: ClaudeCodeSdk = {
    query({ prompt, options }) {
      const script = scripts[Math.min(queries.length, scripts.length - 1)] as Script
      script.onCreate?.(options)
      const record: RecordedQuery = { options, prompt, closed: false }
      queries.push(record)
      // The real SDK starts the CLI through the custom spawn it was given.
      options.spawnClaudeCodeProcess?.({
        command: 'claude',
        args: ['--print'],
        ...options.cwd === undefined ? {} : { cwd: options.cwd },
        env: options.env ?? {},
        signal: (options.abortController ?? new AbortController()).signal,
      })
      const silence = new Promise<never>(() => {})
      const query: ClaudeCodeQuery = {
        async* [Symbol.asyncIterator]() {
          if (script.silent === true) await silence
          for (const item of script.messages ?? []) {
            await Promise.resolve()
            if (item instanceof Error) throw item
            yield item
          }
        },
        initializationResult: () => {
          if (script.silent === true) return silence
          const { discovery = DISCOVERY } = script
          return discovery instanceof Error ? Promise.reject(discovery) : Promise.resolve(discovery)
        },
        close: () => {
          record.closed = true
          if (script.closeError !== undefined) throw script.closeError
        },
      }
      return query
    },
  }
  return { sdk, queries }
}

/**
 * The user messages a recorded query was given.
 * @param record - one recorded `query()` call.
 * @returns every message its prompt yields.
 */
export function promptOf(record: RecordedQuery | undefined): Promise<SDKUserMessage[]> {
  if (record === undefined) throw new Error('no query was recorded')
  return collect(record.prompt)
}

/** Collect an async iterable. */
export async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = []
  for await (const item of source) items.push(item)
  return items
}

/** One fake managed process and what was asked of it. */
export interface FakeChild {
  readonly spec: SubprocessSpawnSpec
  readonly handle: SubprocessHandle
  /** Number of `terminate()` calls. */
  terminated: number
  /** Settle the process as exited. */
  exit(outcome?: SubprocessOutcome): void
  /** Settle the process as failed to run. */
  fail(reason: unknown): void
}

/** How the fake processes behave. */
export interface SpawnerBehavior {
  /** Whether `terminate()` makes the process exit at once; default true. */
  readonly exitOnTerminate?: boolean
  /** Rejection of every `waitForExit()`. */
  readonly waitError?: Error
  /** Whether the process comes without pipes. */
  readonly withoutPipes?: boolean
}

/**
 * A subprocess seam that records every spawn.
 * @param behavior - how its processes behave.
 * @returns the spawn function and the processes it started.
 */
export function fakeSpawner(
  behavior: SpawnerBehavior = {},
): { spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle; children: FakeChild[] } {
  const children: FakeChild[] = []
  const spawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    const done = Promise.withResolvers<SubprocessOutcome>()
    const exited = Promise.withResolvers<boolean>()
    done.promise.catch(() => {})
    const child: FakeChild = {
      spec,
      terminated: 0,
      exit: (outcome = { exitCode: 0, signal: null }) => {
        done.resolve(outcome)
        exited.resolve(true)
      },
      fail: (reason) => {
        done.reject(reason)
        exited.resolve(true)
      },
      handle: {
        stdin: behavior.withoutPipes === true ? undefined : new PassThrough(),
        stdout: behavior.withoutPipes === true ? undefined : new PassThrough(),
        stderr: undefined,
        control: undefined,
        collected: {},
        done: done.promise,
        terminate: () => {
          child.terminated++
          if (behavior.exitOnTerminate !== false) child.exit({ exitCode: null, signal: 'SIGTERM' })
        },
        waitForExit: () => behavior.waitError === undefined ? exited.promise : Promise.reject(behavior.waitError),
      },
    }
    children.push(child)
    return child.handle
  }
  return { spawn, children }
}

/**
 * Everything one operation runs with, over a scripted SDK and fake processes.
 * @param scripts - scripts of the SDK queries, in call order.
 * @param config - plugin configuration.
 * @param behavior - how the fake processes behave.
 * @returns the runtime and what it recorded.
 */
export function fakeRuntime(scripts: Script[], config: Config = {}, behavior: SpawnerBehavior = {}) {
  const fake = fakeSdk(...scripts)
  const spawner = fakeSpawner(behavior)
  const lifetime = new AbortController()
  const teardownFailures: unknown[] = []
  const rateLimits: SDKRateLimitInfo[] = []
  const resolved = resolveConfig(config)
  const processes = new ClaudeCodeProcesses(spawner.spawn, resolved.disposeGraceMs)
  const runtime: ClaudeCodeRuntime = {
    sdk: fake.sdk,
    config: resolved,
    processes,
    lifetime: lifetime.signal,
    workDirectory: () => Promise.resolve('/work'),
    onTeardownFailure: (error) => { teardownFailures.push(error) },
    reportRateLimit: (info) => { rateLimits.push(info) },
  }
  return { runtime, queries: fake.queries, children: spawner.children, lifetime, teardownFailures, processes, rateLimits }
}
