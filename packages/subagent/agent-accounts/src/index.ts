/**
 * Registry of the agent CLIs that plugins launch, such as Claude Code and Codex for the product subagent providers and
 * Claude Code for its model route. Each plugin registers its CLI with `ctx.agentAccounts`; the registry runs the CLI's
 * own read-only status command, keeps the result for a configured time, explains a failed run with the sign-in command
 * when the CLI reports no sign-in, and serves the statuses to Settings through the `agentAccounts` Remote. Runs never
 * wait for a status check. The registry never reads, stores, or forwards a credential file or token, and never runs a
 * command that signs in or out.
 * @module @deepseek-ai/dsh-agent-accounts
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-subprocess'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { AgentAccountError } from './error.ts'
import { runStatusCommand, untilAborted } from './status-command.ts'
import type {
  AgentAccountEntry, AgentAccountStatus, AgentAccountsView, AgentCliAccountHandle, AgentCliAccountProvider, AgentCliId,
} from './types.ts'

export { AgentAccountError, type AgentAccountErrorCode } from './error.ts'
export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The agent CLIs that subagent providers and model routes register, and their sign-in status. */
    agentAccounts: AgentAccounts
  }
}

/** Status freshness and the status command deadline, shared by every registered CLI. */
export interface Config {
  /** Milliseconds a status answers later reads before the next read runs the status command again; 0 keeps none. */
  statusTtlMs: number
  /** Deadline in milliseconds of one status check: the lookup of the CLI, its status command, and the process exit. */
  statusTimeoutMs: number
}

interface RegisteredCli {
  readonly provider: AgentCliAccountProvider
  cached: { readonly status: AgentAccountStatus; readonly checkedAt: number } | undefined
  /** The one status command running for this CLI. */
  running: Promise<AgentAccountStatus> | undefined
  /** The one check queued behind `running` for callers that need a status newer than it; it starts when it ends. */
  queued: Promise<AgentAccountStatus> | undefined
}

/**
 * The model-facing explanation of a failure while the CLI is signed out. It names the sign-in command for the user
 * and tells the model not to run it, since a sign-in opens an interactive browser flow that belongs to the user. The
 * failure's own text follows, because the failure may have another cause.
 */
function signedOut(provider: AgentCliAccountProvider, cause: unknown, detail: string): AgentAccountError {
  const folder = provider.customConfigDir
    ? ` Subagent runs have \`${provider.configDirVariable}\` set, so the sign-in must use the same value.`
    : ''
  return new AgentAccountError(
    `${provider.product} is not signed in. Ask the user to sign in with \`${provider.loginCommand}\` in a terminal; `
    + `do not run it yourself.${folder}\n${detail}`,
    'AGENT_ACCOUNT_SIGNED_OUT',
    { cause },
  )
}

/**
 * The machine-readable code of a failure, which is all a log line says about it: the messages of spawn, module
 * resolution, and parser errors can quote a local path or the command's output.
 */
function failureCode(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  return typeof code === 'string' ? code : 'no error code'
}

function notFound(id: AgentCliId): AgentAccountError {
  return new AgentAccountError(
    `agentAccounts: no agent CLI is registered as ${JSON.stringify(id)}; load the plugin that runs it first.`,
    'AGENT_ACCOUNT_NOT_FOUND',
  )
}

/** Holds the registered agent CLIs, checks their sign-in status, and serves it to Settings. */
export default class AgentAccounts extends TypertRemoteService {
  static inject = ['subprocess']

  static Config: z<Partial<Config>, Config> = z.object({
    statusTtlMs: z.number().min(0).max(MAX_TIMER_DELAY_MS).default(60_000),
    statusTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(15_000),
  })

  private readonly clis = new Map<AgentCliId, RegisteredCli>()
  private readonly lifetime = new AbortController()
  /** Checks, and exits of process ranges that outlived their deadline, that unloading waits for. */
  private readonly unsettled = new Set<Promise<unknown>>()

  /**
   * @param ctx - the Host context that owns the status processes.
   * @param config - status freshness and command deadline.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'agentAccounts')
    ctx.effect(() => async () => {
      // The reason only stops this registry's own status commands; no caller receives it.
      this.lifetime.abort(/* plain-error: internal abort reason */ new Error('agentAccounts: registry disposed'))
      // A settling check can still hand over the exit of its process range.
      while (this.unsettled.size > 0) await Promise.allSettled(this.unsettled)
    }, 'agentAccounts: lifetime')
  }

  /**
   * Register one agent CLI until the returned handle is disposed. The caller wraps the disposal in its own effect.
   * Two plugins that run the same CLI, such as the Claude Code subagent and the Claude Code model route, register under
   * different ids, because each runs it with its own executable and environment and so may use another sign-in.
   * @param provider - the CLI's id, product name, sign-in guidance, status command, and status parser.
   * @returns the handle that explains a failed run and withdraws the registration.
   * @throws `AgentAccountError` with `AGENT_ACCOUNT_DUPLICATE` when another registration holds the id.
   */
  register(provider: AgentCliAccountProvider): AgentCliAccountHandle {
    if (this.clis.has(provider.id)) {
      throw new AgentAccountError(`agentAccounts: ${JSON.stringify(provider.id)} is already registered`, 'AGENT_ACCOUNT_DUPLICATE')
    }
    const cli: RegisteredCli = { provider, cached: undefined, running: undefined, queued: undefined }
    this.clis.set(provider.id, cli)
    let active = true
    return {
      explainFailure: async (cause, detail, signal) => {
        if (!active || signal.aborted) return undefined
        const status = await untilAborted(this.fresh(cli), signal)
        return status?.state === 'signed-out' ? signedOut(provider, cause, detail) : undefined
      },
      dispose: () => {
        if (!active) return
        active = false
        this.clis.delete(provider.id)
      },
    }
  }

  /**
   * Read every registered CLI. A status newer than `statusTtlMs` answers at once; the others run their status command,
   * all concurrently, and a check already running or queued for a CLI is joined.
   * @returns the CLIs in registration order with their status.
   */
  @Remote
  async list(): Promise<AgentAccountsView> {
    const accounts = await Promise.all([...this.clis.values()].map(
      async cli => entryOf(cli.provider, await this.cachedOrRunning(cli)),
    ))
    return { accounts }
  }

  /**
   * Run one CLI's status command again. A check that started before this call does not answer it: while one runs, at
   * most one more is queued behind it, and every refresh that arrives meanwhile joins the queued one.
   * @param id - the registered CLI.
   * @returns the CLI with the new status.
   * @throws `AgentAccountError` with `AGENT_ACCOUNT_NOT_FOUND` when no CLI is registered as `id`.
   */
  @Remote
  async refresh(id: AgentCliId): Promise<AgentAccountEntry> {
    const cli = this.clis.get(id)
    if (cli === undefined) throw notFound(id)
    return entryOf(cli.provider, await this.fresh(cli))
  }

  /** A status no older than the TTL, joining a check already running or queued. */
  private cachedOrRunning(cli: RegisteredCli): Promise<AgentAccountStatus> {
    const { queued, running, cached } = cli
    if (queued !== undefined) return queued
    if (running !== undefined) return running
    if (cached !== undefined && Date.now() - cached.checkedAt < this.config.statusTtlMs) return Promise.resolve(cached.status)
    return this.start(cli)
  }

  /** A status from a check that starts after this call: started now, or queued behind the running one. */
  private fresh(cli: RegisteredCli): Promise<AgentAccountStatus> {
    // The queued check outlives `running` by a few microtasks; it still starts after this call.
    if (cli.queued !== undefined) return cli.queued
    const { running } = cli
    if (running === undefined) return this.start(cli)
    const queued = this.own(running.then(() => {
      cli.queued = undefined
      return this.start(cli)
    }))
    cli.queued = queued
    return queued
  }

  /** Run the status command now; the caller ensures no other check runs for this CLI. */
  private start(cli: RegisteredCli): Promise<AgentAccountStatus> {
    const checkedAt = Date.now()
    const running = this.own(this.check(cli.provider).then((status) => {
      cli.cached = { status, checkedAt }
      cli.running = undefined
      return status
    }))
    cli.running = running
    return running
  }

  /** Keep `work` among the promises unloading waits for until it settles. */
  private own<T>(work: Promise<T>): Promise<T> {
    const owned = work.finally(() => { this.unsettled.delete(owned) })
    this.unsettled.add(owned)
    return owned
  }

  /**
   * Run the status command once; every failure reports `unknown` and logs a reason that names no output or path. A check
   * that unloading ended is no failure and logs nothing.
   */
  private async check(provider: AgentCliAccountProvider): Promise<AgentAccountStatus> {
    const fail = (reason: string): AgentAccountStatus => {
      this.ctx.logger.warn('agentAccounts: %s status check failed: %s', provider.id, reason)
      return { state: 'unknown' }
    }
    try {
      const result = await runStatusCommand(
        this.ctx.subprocess, signal => provider.statusCommand(signal), this.config.statusTimeoutMs, this.lifetime.signal,
        (exit) => {
          void this.own(exit).catch((error: unknown) => {
            this.ctx.logger.warn('agentAccounts: %s status command may still run: %s', provider.id, failureCode(error))
          })
        },
      )
      if (result.kind === 'not-installed') return fail('the executable is not installed for this platform')
      if (result.kind === 'failed') {
        if (result.reason === 'cancelled') return { state: 'unknown' }
        return fail(result.error === undefined ? result.reason : `${result.reason} (${failureCode(result.error)})`)
      }
      return provider.readStatus(result.output)
    } catch (error: unknown) {
      return fail(`check (${failureCode(error)})`)
    }
  }
}

function entryOf(provider: AgentCliAccountProvider, status: AgentAccountStatus): AgentAccountEntry {
  const { id, product, loginCommand, configDirVariable, customConfigDir } = provider
  return { id, product, loginCommand, configDirVariable, customConfigDir, status }
}
