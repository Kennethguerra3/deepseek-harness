/** A subprocess service whose collect-mode processes answer from a script, for agent account specs. */

import { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type {
  SubprocessCollectedOutputs,
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessOutputReader,
  SubprocessSpawnSpec,
  SubprocessTerminalEnvironment,
} from '@deepseek-ai/dsh-subprocess'

/** Output and exit facts one scripted command reports. */
export interface ScriptedReply {
  stdout?: string
  stderr?: string
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  /** Report the stdout stream as truncated, as a collect reader does once the stream exceeded its bound. */
  truncated?: boolean
}

function reader(read: () => { text: string; lossy: boolean }): SubprocessOutputReader {
  return { readFrom: () => ({ ...read(), nextOffset: 0 }) }
}

/** One collect-mode process; it exits when the script replies or when it is terminated. */
export class ScriptedStatusProcess implements SubprocessHandle {
  readonly stdin = undefined
  readonly stdout = undefined
  readonly stderr = undefined
  readonly control = undefined
  readonly collected: SubprocessCollectedOutputs
  readonly done: Promise<SubprocessOutcome>
  terminated = false
  /** Keep the process range occupied after the command exits, until `release` or `lose`. */
  lingering = false
  private readonly range = Promise.withResolvers<boolean>()
  private output: ScriptedReply = {}
  private readonly outcome = Promise.withResolvers<SubprocessOutcome>()

  constructor(readonly spec: SubprocessSpawnSpec) {
    this.done = this.outcome.promise
    this.collected = {
      stdout: reader(() => ({ text: this.output.stdout ?? '', lossy: this.output.truncated === true })),
      stderr: reader(() => ({ text: this.output.stderr ?? '', lossy: false })),
    }
    spec.signal?.addEventListener('abort', () => { this.terminate() }, { once: true })
  }

  /** Finish the command with the given output. */
  reply(reply: ScriptedReply): void {
    this.output = reply
    this.outcome.resolve({ exitCode: reply.exitCode === undefined ? 0 : reply.exitCode, signal: reply.signal ?? null })
  }

  /** Fail the process the way a provider reports a spawn failure after creating the handle. */
  reject(error: Error): void {
    this.outcome.reject(error)
  }

  terminate(): void {
    this.terminated = true
    this.outcome.resolve({ exitCode: null, signal: 'SIGTERM' })
  }

  waitForExit(signal?: AbortSignal): Promise<boolean> {
    if (!this.lingering) return Promise.resolve(true)
    if (signal === undefined) return this.range.promise
    if (signal.aborted) return Promise.resolve(false)
    const left = new Promise<boolean>((resolve) => {
      signal.addEventListener('abort', () => { resolve(false) }, { once: true })
    })
    return Promise.race([left, this.range.promise])
  }

  /** Empty a lingering process range. */
  release(): void {
    this.range.resolve(true)
  }

  /** Make a lingering process range unobservable, as when its provider loses it. */
  lose(error: unknown): void {
    this.range.reject(error)
  }
}

/** Host subprocess service that records each spawn and lets `respond` answer it. */
export class ScriptedSubprocess extends SubprocessRuntime {
  readonly processes: ScriptedStatusProcess[] = []
  respond: (process: ScriptedStatusProcess) => void = (process) => { process.reply({ stdout: 'in' }) }
  refuse: Error | undefined

  override resolveExecutable(command: string): Promise<string> {
    return Promise.resolve(command)
  }

  override terminalEnvironment(): Promise<SubprocessTerminalEnvironment> {
    return Promise.resolve({ platform: 'posix' })
  }

  override spawn(spec: SubprocessSpawnSpec): ScriptedStatusProcess {
    if (this.refuse !== undefined) throw this.refuse
    const process = new ScriptedStatusProcess(spec)
    this.processes.push(process)
    queueMicrotask(() => { this.respond(process) })
    return process
  }

  override spawnTerminal(): Promise<never> {
    throw new Error('status commands never allocate a terminal')
  }
}
