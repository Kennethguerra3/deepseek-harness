/**
 * Claude Code processes as managed children of the shared subprocess service. The Agent SDK asks for a process
 * through its custom-spawn option; this module starts it on `ctx.subprocess`, hands the SDK a view of it, and keeps
 * the handle so a request and the plugin's disposal can wait until the process has really exited.
 *
 * The SDK view mirrors `ManagedClaudeCodeProcess` of `@deepseek-ai/dsh-subagent-claude-code`, which that package
 * does not export for other packages to import.
 */
import { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { LlmError } from '@deepseek-ai/dsh-llm'

/** Starts one managed process; `ctx.subprocess.spawn` in the plugin, a fake in tests. */
export type SpawnManagedProcess = (spec: SubprocessSpawnSpec) => SubprocessHandle

function thrown(value: unknown): Error {
  if (value instanceof Error) return value
  return /* plain-error: carries a non-Error rejection of the subprocess seam to the SDK's error listener. */ new Error(String(value))
}

/**
 * Translate one Agent SDK spawn request to the shared process owner. The subprocess service layers `env` over its
 * own scrubbed copy of the parent environment, so every parent name the SDK's environment leaves out is sent as a
 * removal. The removals come first: on Windows the service applies entries in order and ignores letter case, so a
 * removal after the SDK's value for the same name in another letter case would delete that value.
 * @param options - command, arguments, directory, environment, and forwarded signal from the SDK.
 * @param graceMs - grace between termination tiers.
 * @returns the fully explicit subprocess request.
 */
export function spawnSpec(options: SpawnOptions, graceMs: number): SubprocessSpawnSpec {
  if (options.cwd === undefined || options.cwd.length === 0) {
    throw new LlmError('The Agent SDK asked for a Claude Code process without a working directory', 'TRANSPORT')
  }
  const env: NodeJS.ProcessEnv = {}
  for (const name of Object.keys(scrubbedParentEnv())) {
    if (!(name in options.env)) env[name] = undefined
  }
  Object.assign(env, options.env)
  return {
    argv: [options.command, ...options.args],
    cwd: options.cwd,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
    graceMs,
    signal: options.signal,
    env,
  }
}

type ExitListener = (code: number | null, signal: NodeJS.Signals | null) => void
type ErrorListener = (error: Error) => void

/* jscpd:ignore-start -- the subagent package does not export its own view of a process, as the module comment says. */
/** The Agent SDK's view of one managed process: its pipes, its exit, and a termination request. */
class ManagedProcess implements SpawnedProcess {
  private readonly events = new EventEmitter()
  private outcome: SubprocessOutcome | undefined
  private killRequested = false

  constructor(
    private readonly child: SubprocessHandle,
    readonly stdin: Writable,
    readonly stdout: Readable,
  ) {
    // An `error` event without a listener throws; the SDK attaches its own right after the spawn returns.
    this.events.on('error', () => {})
    void child.done.then(
      (outcome) => {
        this.outcome = outcome
        this.events.emit('exit', outcome.exitCode, outcome.signal)
      },
      (error: unknown) => { this.events.emit('error', thrown(error)) },
    )
  }

  get killed(): boolean {
    return this.killRequested
  }

  get exitCode(): number | null {
    return this.outcome?.exitCode ?? null
  }

  get signalCode(): NodeJS.Signals | null {
    return this.outcome?.signal ?? null
  }

  /** Route the SDK's termination request to the process owner, which runs its own escalation. */
  kill(): boolean {
    if (this.killRequested || this.outcome !== undefined) return false
    this.killRequested = true
    this.child.terminate()
    return true
  }

  on(event: 'exit' | 'error', listener: ExitListener | ErrorListener): void {
    this.events.on(event, listener)
  }

  once(event: 'exit' | 'error', listener: ExitListener | ErrorListener): void {
    this.events.once(event, listener)
  }

  off(event: 'exit' | 'error', listener: ExitListener | ErrorListener): void {
    this.events.off(event, listener)
  }
}
/* jscpd:ignore-end */

/** Every Claude Code process this plugin started and has not yet seen exit. */
export class ClaudeCodeProcesses {
  private readonly live = new Set<SubprocessHandle>()
  private closed = false

  /**
   * @param spawnProcess - starts one managed process.
   * @param graceMs - grace between termination tiers.
   */
  constructor(private readonly spawnProcess: SpawnManagedProcess, private readonly graceMs: number) {}

  /**
   * Start the process the Agent SDK asked for.
   * @param options - the SDK's spawn request.
   * @param started - receives the handle before the SDK sees the process, so the caller can wait for its exit.
   * @returns the SDK's view of the process.
   * @throws {LlmError} `ABORTED` once {@link quiesce} was called; `TRANSPORT` when the process cannot serve the SDK.
   */
  start(options: SpawnOptions, started: (handle: SubprocessHandle) => void): SpawnedProcess {
    if (this.closed) throw new LlmError('The Claude Code route was closed before its process started', 'ABORTED')
    const handle = this.spawnProcess(spawnSpec(options, this.graceMs))
    this.live.add(handle)
    const forget = (): void => { this.live.delete(handle) }
    // A wait that fails means the owner can no longer observe the process; nothing is left to wait for here.
    void handle.waitForExit().then(forget, forget)
    started(handle)
    if (handle.stdin === undefined || handle.stdout === undefined) {
      handle.terminate()
      throw new LlmError('The Claude Code process started without the pipes the Agent SDK talks through', 'TRANSPORT')
    }
    return new ManagedProcess(handle, handle.stdin, handle.stdout)
  }

  /**
   * Refuse every later start, end every process still running, and wait until each has exited.
   * @returns after every process has exited or its owner stopped observing it.
   */
  async quiesce(): Promise<void> {
    this.closed = true
    await Promise.allSettled([...this.live].map(handle => endProcess(handle)))
  }
}

/**
 * End one process and wait until it has exited.
 * @param handle - process to end; ending one that already exited is a no-op.
 * @returns after the process and everything it started have exited.
 * @throws when the owner can no longer observe the process.
 */
export async function endProcess(handle: SubprocessHandle): Promise<void> {
  handle.terminate()
  await handle.waitForExit()
}
