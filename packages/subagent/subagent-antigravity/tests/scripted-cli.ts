/** An Antigravity CLI process that prints what a test scripts, on the subprocess handle a run uses. */

import { PassThrough } from 'node:stream'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'

/** The first event of every accepted run. */
export const INIT = { event: 'init', conversation_id: 'c1', init: { cwd: '/w', tools: ['run_command'], permission_mode: 'request-review' } }

/** One `step_update` event. */
export function step(index: number, text?: string, type = 'agent_response'): object {
  return {
    event: 'step_update',
    step_update: { step_index: index, step_type: type, state: 'ACTIVE', ...text === undefined ? {} : { text_delta: text } },
  }
}

/** One `step_update` event of a tool call, as the CLI reports it. */
export function toolCall(name: string, state: string, fields: Record<string, unknown> = {}): object {
  return {
    event: 'step_update',
    step_update: { step_index: 3, step_type: 'tool', state, tool_name: name, tool_info: { name, parameters: {} }, ...fields },
  }
}

/** The last event of a turn. */
export function result(fields: Record<string, unknown>): object {
  return { event: 'result', result: { conversation_id: 'c1', ...fields } }
}

export class ScriptedCli implements SubprocessHandle {
  readonly stdin = undefined
  readonly stdout = new PassThrough()
  readonly stderr = undefined
  readonly control = undefined
  readonly collected = {}
  readonly done: Promise<SubprocessOutcome>
  terminations = 0
  /** Keep the process range occupied until `release` or `lose`. */
  lingering = false
  private readonly outcome = Promise.withResolvers<SubprocessOutcome>()
  private readonly range = Promise.withResolvers<boolean>()

  constructor(readonly spec: SubprocessSpawnSpec) {
    this.done = this.outcome.promise
    this.done.catch(() => {})
    this.range.promise.catch(() => {})
  }

  /** Print events, one per line. */
  print(...events: readonly object[]): void {
    for (const event of events) this.stdout.write(`${JSON.stringify(event)}\n`)
  }

  /** End the process on its own. */
  exit(exitCode: number | null, signal: NodeJS.Signals | null = null): void {
    this.outcome.resolve({ exitCode, signal })
    this.stdout.end()
  }

  /** Fail the process as a provider reports one that never started. */
  fail(error: Error): void {
    this.outcome.reject(error)
  }

  terminate(): void {
    this.terminations++
    this.exit(null, 'SIGTERM')
  }

  waitForExit(signal?: AbortSignal): Promise<boolean> {
    if (!this.lingering) return Promise.resolve(true)
    if (signal === undefined) return this.range.promise
    const left = new Promise<boolean>((resolve) => {
      signal.addEventListener('abort', () => { resolve(false) }, { once: true })
    })
    return Promise.race([left, this.range.promise])
  }

  /** Empty a lingering process range. */
  release(): void {
    this.range.resolve(true)
  }

  /** Make the process range unobservable. */
  lose(error: Error): void {
    this.lingering = true
    this.range.reject(error)
  }
}
