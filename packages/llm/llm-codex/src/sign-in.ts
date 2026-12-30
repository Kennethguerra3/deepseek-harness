/**
 * The sign-in check before each request: `codex login status` through the package-local Codex wrapper, in the
 * Session's folder. Only the sign-in method that `@deepseek-ai/dsh-agent-accounts/codex` reads from the output
 * survives; dsh never reads Codex's credential files.
 *
 * @module @deepseek-ai/dsh-llm-codex/sign-in
 */

import type { AgentAccountStatus } from '@deepseek-ai/dsh-agent-accounts'
import { CODEX_LOGIN_COMMAND, CODEX_STATUS_ARGS, readCodexStatus } from '@deepseek-ai/dsh-agent-accounts/codex'
import { agentCliFailure } from '@deepseek-ai/dsh-llm-agent-cli'
import type {
  SubprocessHandle, SubprocessOutcome, SubprocessOutputReader, SubprocessRuntime,
} from '@deepseek-ai/dsh-subprocess'
import { codexArgv } from '@deepseek-ai/dsh-subagent-codex/run'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'

/** Bound of each output stream in bytes; the command prints one line. */
const STATUS_OUTPUT_BYTES = 65_536

const STATUS_TIMEOUT = 'LLM_CODEX_STATUS_TIMEOUT'

/** One sign-in check. */
export interface SignInCheck {
  /** The Session's folder, where the command runs. */
  readonly cwd: string
  /** Configured environment entries, layered over the credential-scrubbed parent environment. */
  readonly env: Readonly<Record<string, string>>
  /** Grace in milliseconds between the termination tiers of the command's process. */
  readonly graceMs: number
  /** Time in milliseconds the command has to report the status. */
  readonly timeoutMs: number
  /** Cancels the check; the command's process is then ended. */
  readonly signal: AbortSignal
}

/** How the command's own process ended, or why the subprocess service could not report it. */
type Ended = { readonly outcome: SubprocessOutcome } | { readonly failure: unknown }

/** The whole text of a collected stream; undefined when part of it was dropped. */
function whole(reader: SubprocessOutputReader | undefined): string | undefined {
  /* v8 ignore next -- collect-mode stdio always yields both readers. */
  if (reader === undefined) return undefined
  const read = reader.readFrom(0)
  return read.lossy ? undefined : read.text
}

/** The status `codex login status` reports; the check settles once its whole process range has exited. */
async function readSignIn(subprocess: Pick<SubprocessRuntime, 'spawn'>, check: SignInCheck): Promise<AgentAccountStatus> {
  using limit = deadline(check.signal, check.timeoutMs, STATUS_TIMEOUT)
  let child: SubprocessHandle
  try {
    child = subprocess.spawn({
      argv: codexArgv(CODEX_STATUS_ARGS),
      cwd: check.cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: STATUS_OUTPUT_BYTES },
        stderr: { maxBytes: STATUS_OUTPUT_BYTES },
      },
      graceMs: check.graceMs,
      signal: limit.signal,
      env: { ...check.env },
    })
  } catch (error: unknown) {
    throw agentCliFailure('dsh could not start `codex login status` to check the sign-in of Codex.', 'AGENT_CLI_FAILED', error)
  }
  const ended = await child.done.then(
    (outcome): Ended => ({ outcome }),
    (failure: unknown): Ended => ({ failure }),
  )
  // Codex can leave helper processes behind; none may outlive the check.
  child.terminate()
  try {
    await child.waitForExit()
  } catch (error: unknown) {
    throw agentCliFailure('dsh could not confirm that `codex login status` exited.', 'AGENT_CLI_FAILED', error)
  }
  if (check.signal.aborted) throw agentCliFailure('The Codex request was cancelled', 'ABORTED')
  if (timeoutOf(limit.signal, STATUS_TIMEOUT) !== undefined) {
    throw agentCliFailure(
      `\`codex login status\` did not report the sign-in of Codex within ${check.timeoutMs} ms. `
      + 'Send the message again, or raise `statusTimeoutMs` in the settings of this model route.',
      'AGENT_CLI_FAILED',
    )
  }
  if ('failure' in ended) {
    throw agentCliFailure('dsh could not run `codex login status` to check the sign-in of Codex.', 'AGENT_CLI_FAILED', ended.failure)
  }
  const stdout = whole(child.collected.stdout)
  const stderr = whole(child.collected.stderr)
  if (stdout === undefined || stderr === undefined) return { state: 'unknown' }
  return readCodexStatus({ stdout, stderr, exitCode: ended.outcome.exitCode })
}

/**
 * Require that Codex is signed in with ChatGPT, so that a request runs on the user's plan.
 * @param subprocess - the service that starts the command.
 * @param check - where and how long the command runs.
 * @throws {LlmError} `ABORTED` when `check.signal` aborts; `MISSING_CREDENTIAL` when Codex is signed out, or signed in
 *   with an API key or another method than ChatGPT; `AGENT_CLI_FAILED` when the command cannot start, does not finish
 *   in time, or prints a status that dsh does not recognize. The command's process range has exited in every case.
 */
export async function requireChatGptSignIn(subprocess: Pick<SubprocessRuntime, 'spawn'>, check: SignInCheck): Promise<void> {
  const status = await readSignIn(subprocess, check)
  const signIn = `Run \`${CODEX_LOGIN_COMMAND}\` in a terminal, sign in with ChatGPT, and send the message again.`
  switch (status.state) {
    case 'signed-in':
      if (status.method === 'subscription') return
      throw agentCliFailure(
        status.method === 'api-key'
          ? `Codex is signed in with an API key, and this route runs only on your ChatGPT plan. ${signIn}`
          : `Codex did not report a ChatGPT sign-in, and this route runs only on your ChatGPT plan. ${signIn}`,
        'MISSING_CREDENTIAL',
      )
    case 'signed-out':
      throw agentCliFailure(`Codex is not signed in on this computer. ${signIn}`, 'MISSING_CREDENTIAL')
    default:
      throw agentCliFailure('dsh could not read the sign-in status of Codex from `codex login status`.', 'AGENT_CLI_FAILED')
  }
}
