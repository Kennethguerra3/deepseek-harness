/**
 * Registry of the agent CLIs that plugins launch, such as Claude Code and Codex for the product subagent providers and
 * Claude Code for its model route. Each plugin registers its CLI with `ctx.agentAccounts`, and a catalog plugin registers
 * every known CLI as a candidate that stands for its product while no plugin of that product is loaded. The registry runs
 * the CLI's own read-only status command, keeps the result for a configured time, explains a failed run with the sign-in
 * command when the CLI reports no sign-in, and serves the statuses to Settings through the `agentAccounts` Remote. Runs never
 * wait for a status check. It also keeps the subscription's usage limits in memory: the ones a plugin reads from its own
 * requests, and the ones a CLI's read-only usage command prints when the user asks for them while the CLI is signed in.
 * The registry never reads, stores, or forwards a credential file or token, and never runs a command that signs in or out.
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
  AgentAccountEntry, AgentAccountStatus, AgentAccountsView, AgentCliAccountHandle, AgentCliAccountProvider, AgentCliCandidate,
  AgentCliId, AgentCliQuotaCommand, AgentCliQuotaSource, AgentCliStatusOutput, AgentQuotaReport, AgentQuotaView, AgentQuotaWindow,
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
  /** The same registration as a catalog candidate; undefined for a CLI that a loaded plugin registered. */
  readonly candidate: AgentCliCandidate | undefined
  cached: { readonly status: AgentAccountStatus; readonly checkedAt: number } | undefined
  /** The one status command running for this CLI. */
  running: Promise<AgentAccountStatus> | undefined
  /** The one check queued behind `running` for callers that need a status newer than it; it starts when it ends. */
  queued: Promise<AgentAccountStatus> | undefined
  /** The usage limits the registration's requests reported or its usage command printed; in memory only. */
  quota: AgentQuotaReport
  /** The one usage command running for this registration. */
  quotaRunning: Promise<void> | undefined
}

/** A registration from {@link AgentAccounts.registerCandidate}. */
type CatalogCli = RegisteredCli & { readonly candidate: AgentCliCandidate }

function isCatalog(cli: RegisteredCli): cli is CatalogCli {
  return cli.candidate !== undefined
}

/** The two warnings of one kind of check; the CLI's id and the reason fill them. */
interface CheckLog {
  /** The check failed, so it reports its failure value. */
  readonly failed: string
  /** The process range outlived the deadline and the subprocess service lost track of it. */
  readonly lingering: string
}

const STATUS_LOG: CheckLog = {
  failed: 'agentAccounts: %s status check failed: %s',
  lingering: 'agentAccounts: %s status command may still run: %s',
}

const QUOTA_LOG: CheckLog = {
  failed: 'agentAccounts: %s usage limit check failed: %s',
  lingering: 'agentAccounts: %s usage limit command may still run: %s',
}

const NOT_INSTALLED: AgentAccountStatus = { state: 'not-installed' }
const UNKNOWN: AgentAccountStatus = { state: 'unknown' }
const PENDING: AgentQuotaReport = { state: 'pending' }
const UNREPORTED: AgentQuotaReport = { state: 'unreported' }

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

function noQuotaCommand(provider: AgentCliAccountProvider): AgentAccountError {
  return new AgentAccountError(
    `agentAccounts: ${provider.product} has no command that reports its usage limits; only its own requests can report them.`,
    'AGENT_ACCOUNT_NO_QUOTA_COMMAND',
  )
}

/** A copy of one window with only its known fields, so nothing else a provider attached reaches Settings. */
function windowOf({ window, used, resetsAt, state, observedAt }: AgentQuotaWindow): AgentQuotaWindow {
  return {
    window, state, observedAt,
    ...used === undefined ? {} : { used },
    ...resetsAt === undefined ? {} : { resetsAt },
  }
}

function needsSignIn(provider: AgentCliAccountProvider): AgentAccountError {
  return new AgentAccountError(
    `agentAccounts: ${provider.product} is not signed in, so its usage command does not run; sign in with `
    + `\`${provider.loginCommand}\` in a terminal and ask again.`,
    'AGENT_ACCOUNT_QUOTA_NEEDS_SIGN_IN',
  )
}

/**
 * The report with `window`, a newer report from a request, in place of the earlier report of its period. A window that
 * does not stop requests also drops every earlier window without a renewal time, which would otherwise never expire:
 * requests run again, so a refusal of an unnamed period no longer holds.
 */
function withWindow(report: AgentQuotaReport, window: AgentQuotaWindow): AgentQuotaReport {
  const outlived = (other: AgentQuotaWindow): boolean => window.state !== 'reached' && other.resetsAt === undefined
  const kept = report.state === 'reported'
    ? report.windows.filter(other => other.window !== window.window && !outlived(other))
    : []
  return { state: 'reported', windows: [...kept, windowOf(window)] }
}

/** The registration that holds an entry's usage limits, and where they come from. */
interface QuotaOwner {
  readonly cli: RegisteredCli
  readonly source: AgentCliQuotaSource
}

/**
 * The registration whose usage limits an entry shows: its own source, or else its product candidate's source. A
 * candidate's usage command runs with dsh's own environment whichever plugin registered the product, so the entry
 * shows its report. A candidate's `requests` source only tells that the product's requests report limits: the entry
 * keeps its own report, which stays `pending` because the Service ignores reports from a registration without that
 * source, and the requests of another plugin may use another sign-in.
 */
function quotaOwner(cli: RegisteredCli, catalog: CatalogCli | undefined): QuotaOwner | undefined {
  const own = cli.provider.quota
  if (own !== undefined) return { cli, source: own }
  const shared = catalog?.provider.quota
  if (catalog === undefined || shared === undefined) return undefined
  return shared.kind === 'command' ? { cli: catalog, source: shared } : { cli, source: shared }
}

/**
 * What Settings receives about one registration's usage limits. A window whose renewal time has passed no longer
 * describes the limit, so a report left with none is `pending` again.
 */
function quotaView(owner: QuotaOwner | undefined, now: number): AgentQuotaView | undefined {
  if (owner === undefined) return undefined
  const { cli: { quota }, source } = owner
  if (quota.state !== 'reported') return { source: source.kind, report: quota }
  const windows = quota.windows.filter(window => window.resetsAt === undefined || window.resetsAt > now)
  return { source: source.kind, report: windows.length === 0 ? PENDING : { state: 'reported', windows } }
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
    const cli = this.add(provider, undefined)
    let active = true
    return {
      explainFailure: async (cause, detail, signal) => {
        if (!active || signal.aborted) return undefined
        const status = await untilAborted(this.fresh(cli), signal)
        return status?.state === 'signed-out' ? signedOut(provider, cause, detail) : undefined
      },
      reportQuota: (window) => {
        if (active && provider.quota?.kind === 'requests') cli.quota = withWindow(cli.quota, window)
      },
      dispose: () => {
        if (!active) return
        active = false
        this.clis.delete(provider.id)
      },
    }
  }

  /**
   * Register a CLI from the catalog of known agent CLIs until the returned disposer runs. The caller wraps the disposal
   * in its own effect. The candidate is listed while no registration from {@link register} has its `product`; those
   * registrations then take its place in {@link list} and carry its activations.
   * @param candidate - the CLI's id, product, sign-in guidance, status command and parser, and activations.
   * @returns the disposer that withdraws the candidate; idempotent.
   * @throws `AgentAccountError` with `AGENT_ACCOUNT_DUPLICATE` when another registration holds the id, or another
   *   candidate the product.
   */
  registerCandidate(candidate: AgentCliCandidate): () => void {
    if ([...this.clis.values()].some(cli => cli.candidate?.product === candidate.product)) {
      throw new AgentAccountError(
        `agentAccounts: a candidate for ${JSON.stringify(candidate.product)} is already registered`, 'AGENT_ACCOUNT_DUPLICATE',
      )
    }
    const cli = this.add(candidate, candidate)
    return () => {
      if (this.clis.get(candidate.id) === cli) this.clis.delete(candidate.id)
    }
  }

  /** Hold one registration under its id. */
  private add(provider: AgentCliAccountProvider, candidate: AgentCliCandidate | undefined): RegisteredCli {
    if (this.clis.has(provider.id)) {
      throw new AgentAccountError(`agentAccounts: ${JSON.stringify(provider.id)} is already registered`, 'AGENT_ACCOUNT_DUPLICATE')
    }
    const cli: RegisteredCli = {
      provider, candidate, cached: undefined, running: undefined, queued: undefined, quota: PENDING, quotaRunning: undefined,
    }
    this.clis.set(provider.id, cli)
    return cli
  }

  /**
   * Read every listed CLI: each registration from {@link register}, and each candidate whose product no such
   * registration has. A status newer than `statusTtlMs` answers at once; the others run their status command, all
   * concurrently, and a check already running or queued for a CLI is joined. A hidden candidate runs nothing.
   * @returns the CLIs in registration order with their status, except that the registrations of a product that has a
   *   candidate take the candidate's place.
   */
  @Remote
  async list(): Promise<AgentAccountsView> {
    const registered = [...this.clis.values()]
    const catalogs = new Map(registered.filter(isCatalog).map(cli => [cli.provider.product, cli]))
    const active = Map.groupBy(registered.filter(cli => cli.candidate === undefined), cli => cli.provider.product)
    const listed = registered.flatMap((cli) => {
      const { product } = cli.provider
      if (cli.candidate !== undefined) return active.get(product) ?? [cli]
      return catalogs.has(product) ? [] : [cli]
    })
    const accounts = await Promise.all(listed.map(
      async cli => entryOf(cli, catalogs.get(cli.provider.product), await this.cachedOrRunning(cli)),
    ))
    return { accounts }
  }

  /**
   * Run one CLI's status command again. A check that started before this call does not answer it: while one runs, at
   * most one more is queued behind it, and every refresh that arrives meanwhile joins the queued one. A hidden candidate
   * is checked as well.
   * @param id - the registered CLI.
   * @returns the CLI with the new status.
   * @throws `AgentAccountError` with `AGENT_ACCOUNT_NOT_FOUND` when no CLI is registered as `id`.
   */
  @Remote
  async refresh(id: AgentCliId): Promise<AgentAccountEntry> {
    const cli = this.registered(id)
    return entryOf(cli, this.catalogOf(cli.provider.product), await this.fresh(cli))
  }

  /**
   * Run the usage command that the entry of `id` shows the limits of: its own, or its product's candidate's. It runs only
   * while the entry's status, as {@link list} reads it, is `signed-in`, so a signed-out CLI is not asked; a command
   * already running is joined. Only this method runs a usage command; nothing runs it on a schedule.
   * @param id - the registered CLI.
   * @returns the CLI with its new usage limits, and its status as {@link list} reads it.
   * @throws `AgentAccountError` with `AGENT_ACCOUNT_NOT_FOUND` when no CLI is registered as `id`,
   *   `AGENT_ACCOUNT_NO_QUOTA_COMMAND` when its entry shows no usage command, or `AGENT_ACCOUNT_QUOTA_NEEDS_SIGN_IN` when
   *   its status is not `signed-in`.
   */
  @Remote
  async refreshQuota(id: AgentCliId): Promise<AgentAccountEntry> {
    const cli = this.registered(id)
    const catalog = this.catalogOf(cli.provider.product)
    const owner = quotaOwner(cli, catalog)
    if (owner?.source.kind !== 'command') throw noQuotaCommand(cli.provider)
    if ((await this.cachedOrRunning(cli)).state !== 'signed-in') throw needsSignIn(cli.provider)
    await (owner.cli.quotaRunning ?? this.startQuota(owner.cli, owner.source))
    return entryOf(cli, catalog, await this.cachedOrRunning(cli))
  }

  private registered(id: AgentCliId): RegisteredCli {
    const cli = this.clis.get(id)
    if (cli === undefined) throw notFound(id)
    return cli
  }

  /** The candidate registered for `product`, which may be hidden. */
  private catalogOf(product: string): CatalogCli | undefined {
    return [...this.clis.values()].filter(isCatalog).find(cli => cli.provider.product === product)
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

  /** Run the usage command now; the caller ensures no other runs for this registration. */
  private startQuota(cli: RegisteredCli, source: AgentCliQuotaCommand): Promise<void> {
    const read = (output: AgentCliStatusOutput): AgentQuotaReport => {
      const windows = source.read(output, Date.now()).map(windowOf)
      return windows.length === 0 ? UNREPORTED : { state: 'reported', windows }
    }
    const running = this.own(this.run(cli.provider.id, QUOTA_LOG, signal => source.command(signal), read, UNREPORTED, UNREPORTED)
      .then((report) => {
        cli.quota = report
        cli.quotaRunning = undefined
      }))
    cli.quotaRunning = running
    return running
  }

  /** Keep `work` among the promises unloading waits for until it settles. */
  private own<T>(work: Promise<T>): Promise<T> {
    const owned = work.finally(() => { this.unsettled.delete(owned) })
    this.unsettled.add(owned)
    return owned
  }

  /** Run the status command once and classify its output with the provider's parser. */
  private check(provider: AgentCliAccountProvider): Promise<AgentAccountStatus> {
    return this.run(
      provider.id, STATUS_LOG, signal => provider.statusCommand(signal), output => provider.readStatus(output), NOT_INSTALLED,
      UNKNOWN,
    )
  }

  /**
   * Run one read-only command; every failure reports `failed` and logs a reason that names no output or path. A check
   * that unloading ended, or that found no executable, is no failure and logs nothing.
   * @param id - the CLI the log names.
   * @param log - the warnings of this kind of check.
   * @param command - the provider's lookup of the command.
   * @param read - the provider's reading of the finished command.
   * @param missing - the result when the executable is not installed.
   * @param failed - the result when the command could not run, did not finish, or the provider threw.
   */
  private async run<T>(
    id: AgentCliId, log: CheckLog, command: AgentCliAccountProvider['statusCommand'], read: (output: AgentCliStatusOutput) => T,
    missing: T, failed: T,
  ): Promise<T> {
    const fail = (reason: string): T => {
      this.ctx.logger.warn(log.failed, id, reason)
      return failed
    }
    try {
      const result = await runStatusCommand(
        this.ctx.subprocess, command, this.config.statusTimeoutMs, this.lifetime.signal,
        (exit) => {
          void this.own(exit).catch((error: unknown) => {
            this.ctx.logger.warn(log.lingering, id, failureCode(error))
          })
        },
      )
      if (result.kind === 'not-installed') return missing
      if (result.kind === 'failed') {
        if (result.reason === 'cancelled') return failed
        return fail(result.error === undefined ? result.reason : `${result.reason} (${failureCode(result.error)})`)
      }
      return read(result.output)
    } catch (error: unknown) {
      return fail(`check (${failureCode(error)})`)
    }
  }
}

/**
 * The entry Settings receives for one registration.
 * @param cli - the registration.
 * @param catalog - the candidate of the registration's product, whose activations the entry carries.
 * @param status - the registration's status.
 */
function entryOf(cli: RegisteredCli, catalog: CatalogCli | undefined, status: AgentAccountStatus): AgentAccountEntry {
  const { id, product, loginCommand, configDirVariable, customConfigDir } = cli.provider
  const quota = quotaView(quotaOwner(cli, catalog), Date.now())
  return {
    id, product, loginCommand, configDirVariable, customConfigDir, status,
    ...cli.candidate === undefined ? {} : { candidate: true as const },
    ...catalog === undefined ? {} : { activations: catalog.candidate.activations },
    ...quota === undefined ? {} : { quota },
  }
}
