/** Run one agent CLI status command through the subprocess service, bounded by a deadline and an output limit. */

import { homedir } from 'node:os'
import type {
  SubprocessHandle, SubprocessOutcome, SubprocessOutputReader, SubprocessRuntime,
} from '@deepseek-ai/dsh-subprocess'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { AgentCliAccountProvider, AgentCliStatusCommand, AgentCliStatusOutput } from './types.ts'

/** In-memory bound of each output stream in bytes; a status command prints a few hundred. */
export const STATUS_OUTPUT_LIMIT_BYTES = 65_536

const TIMEOUT_CODE = 'AGENT_ACCOUNT_STATUS_TIMEOUT'

/** Why a status command yielded no output for its provider. */
export type StatusCommandFailureReason =
  /** The subprocess service refused the spawn or could not run the executable. */
  | 'spawn'
  /** The deadline elapsed. */
  | 'timeout'
  /** The registry unloaded during the check. */
  | 'cancelled'
  /** The process ended by a signal it was not sent by this command's deadline. */
  | 'signal'
  /** A stream exceeded {@link STATUS_OUTPUT_LIMIT_BYTES}. */
  | 'too-large'

/** The result of one status command. A failure carries no output text. */
export type StatusCommandResult =
  /** The provider found no executable to run. */
  | { readonly kind: 'not-installed' }
  | { readonly kind: 'exited'; readonly output: AgentCliStatusOutput }
  | { readonly kind: 'failed'; readonly reason: StatusCommandFailureReason; readonly error?: unknown }

/** How the command's own process ended: its exit facts, or the service's failure to run it. */
type Settled = { readonly outcome: SubprocessOutcome } | { readonly error: unknown }

function complete(reader: SubprocessOutputReader | undefined): string | undefined {
  /* v8 ignore next -- collect-mode stdio always yields both readers. */
  if (reader === undefined) return undefined
  const read = reader.readFrom(0)
  return read.lossy ? undefined : read.text
}

/** The provider's command, looked up as one promise that never rejects. */
async function lookUp(
  statusCommand: AgentCliAccountProvider['statusCommand'], signal: AbortSignal,
): Promise<{ readonly command: AgentCliStatusCommand | undefined } | { readonly error: unknown }> {
  try {
    return { command: await statusCommand(signal) }
  } catch (error: unknown) {
    return { error }
  }
}

/** Read a signal without narrowing it, since it can abort across a later await. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/**
 * Settle with `work`, or with undefined as soon as `signal` aborts; `work` keeps running.
 * @param work - a promise that never rejects.
 * @param signal - stops the wait.
 * @returns the value of `work`, or undefined when `signal` aborted first.
 */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return undefined
  return new Promise<T | undefined>((resolve) => {
    const abort = (): void => { resolve(undefined) }
    signal.addEventListener('abort', abort, { once: true })
    void work.then(resolve).finally(() => { signal.removeEventListener('abort', abort) })
  })
}

/**
 * Look the command up, run it in the user's home directory with stdin closed and both streams collected in memory, then
 * wait for its whole process range to exit. One deadline bounds all of it, a lookup that ignores its signal included.
 * Once it elapses the result is `timeout` and the exit of the terminated range goes to `ownExit`. Once `lifetime` aborts, the result
 * waits for that exit instead, and a call that starts later spawns nothing.
 * @param subprocess - the subprocess service that owns the process range.
 * @param statusCommand - the provider's lookup of its fixed argv, environment entries, and termination grace.
 * @param timeoutMs - deadline in milliseconds.
 * @param lifetime - aborts when the registry unloads.
 * @param ownExit - receives the pending exit of a range that outlived the deadline; the registry waits for it on unload.
 * @returns the complete output and exit code, that no executable is installed, or the failure reason without output.
 * @throws the lookup's own failure, or when the subprocess service can no longer observe the process range after the command exits.
 */
export async function runStatusCommand(
  subprocess: SubprocessRuntime,
  statusCommand: AgentCliAccountProvider['statusCommand'],
  timeoutMs: number,
  lifetime: AbortSignal,
  ownExit: (exit: Promise<boolean>) => void,
): Promise<StatusCommandResult> {
  if (isAborted(lifetime)) return { kind: 'failed', reason: 'cancelled' }
  using limit = deadline(lifetime, timeoutMs, TIMEOUT_CODE)
  const found = await untilAborted(lookUp(statusCommand, limit.signal), limit.signal)
  if (found === undefined) return { kind: 'failed', reason: isAborted(lifetime) ? 'cancelled' : 'timeout' }
  if ('error' in found) throw found.error
  const { command } = found
  if (command === undefined) return { kind: 'not-installed' }
  let handle: SubprocessHandle
  try {
    handle = subprocess.spawn({
      argv: command.argv,
      cwd: homedir(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: STATUS_OUTPUT_LIMIT_BYTES },
        stderr: { maxBytes: STATUS_OUTPUT_LIMIT_BYTES },
      },
      graceMs: command.graceMs,
      signal: limit.signal,
      env: { ...command.env },
    })
  } catch (error: unknown) {
    return { kind: 'failed', reason: 'spawn', error }
  }
  const settled = await untilAborted(handle.done.then(
    (outcome): Settled => ({ outcome }),
    (error: unknown): Settled => ({ error }),
  ), limit.signal)
  // The CLI may leave descendants behind; the range must be empty before the check settles.
  handle.terminate()
  const emptied = settled !== undefined && await handle.waitForExit(limit.signal)
  if (!emptied) {
    if (lifetime.aborted) await handle.waitForExit()
    else ownExit(handle.waitForExit())
  }
  if (timeoutOf(limit.signal, TIMEOUT_CODE) !== undefined) return { kind: 'failed', reason: 'timeout' }
  if (lifetime.aborted) return { kind: 'failed', reason: 'cancelled' }
  /* v8 ignore next -- only an abort of the deadline leaves `settled` undefined, and both aborts returned above. */
  if (settled === undefined) return { kind: 'failed', reason: 'timeout' }
  if ('error' in settled) return { kind: 'failed', reason: 'spawn', error: settled.error }
  const { outcome } = settled
  if (outcome.signal !== null) return { kind: 'failed', reason: 'signal' }
  const stdout = complete(handle.collected.stdout)
  const stderr = complete(handle.collected.stderr)
  if (stdout === undefined || stderr === undefined) return { kind: 'failed', reason: 'too-large' }
  return { kind: 'exited', output: { stdout, stderr, exitCode: outcome.exitCode } }
}
