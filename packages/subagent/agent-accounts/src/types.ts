/**
 * Credential-free sign-in status of the agent CLIs that plugins launch, the registration a plugin gives
 * `ctx.agentAccounts`, and what Settings receives about each CLI.
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { AgentAccountError } from './error.ts'

/**
 * Identifies one registered agent CLI: the name of the plugin instance that launches it, such as a subagent provider
 * name or `llm-claude-code` for the Claude Code model route.
 */
export type AgentCliId = Branded<'AgentCliId'>

/**
 * The id the Claude Code model route registers its CLI under. The Host registration and the client that looks the entry
 * up both declare their constant with this type, so neither can drift from the other.
 */
export type ClaudeCodeRouteAccountId = 'llm-claude-code'

/** The Claude Code sign-in command, which a client also shows while no Claude Code CLI is registered. */
export type ClaudeCodeLoginCommand = 'claude auth login'

/** How a signed-in CLI authenticates its requests. */
export type AgentAccountMethod =
  /** A sign-in to the vendor's subscription plan, such as a Claude.ai or ChatGPT account. */
  | 'subscription'
  /** An API key, which bills the vendor's API account. */
  | 'api-key'

/**
 * What the CLI's own status command reported. The status carries no account identity: no email address, organization,
 * token, or output text of the command.
 */
export type AgentAccountStatus =
  /**
   * The CLI has a usable sign-in. `method` is absent when the CLI reports a method this status does not classify, and
   * `plan` is the vendor's plan name, such as `max`, when the CLI reports one.
   */
  | { readonly state: 'signed-in'; readonly method?: AgentAccountMethod; readonly plan?: string }
  /** The CLI has no sign-in; its runs fail unless a project supplies its own credentials. */
  | { readonly state: 'signed-out' }
  /** The provider found no executable of the CLI on this computer. */
  | { readonly state: 'not-installed' }
  /**
   * The CLI is installed and has no command that reports its sign-in without starting one, so only a run can tell.
   * Its provider's status command checks that the CLI starts, such as `--version`.
   */
  | { readonly state: 'unverifiable' }
  /** The status command could not run, did not finish, or reported output the provider does not recognize. */
  | { readonly state: 'unknown' }

/** The fixed command that reports a CLI's sign-in status without changing it. */
export interface AgentCliStatusCommand {
  /** The absolute executable and its fixed arguments; the Host never adds or substitutes an element. */
  readonly argv: readonly string[]
  /**
   * The provider's explicit environment entries, which the subprocess service layers over its credential-scrubbed
   * parent environment exactly as for the provider's runs, so the status describes the sign-in a run would use.
   * `undefined` removes a parent entry that the provider's runs do not inherit.
   */
  readonly env: Readonly<Record<string, string | undefined>>
  /** Positive termination grace in milliseconds for the command's process range. */
  readonly graceMs: number
}

/** The bounded output of one status command, which the Host passes only to the provider that registered the CLI. */
export interface AgentCliStatusOutput {
  /** Standard output, complete; the Host does not call the provider when the output exceeded its bound. */
  readonly stdout: string
  /** Standard error, complete; the Host does not call the provider when the output exceeded its bound. */
  readonly stderr: string
  /** Exit code, or null when the process ended by a signal. */
  readonly exitCode: number | null
}

/** The period a usage limit counts over. */
export type AgentQuotaWindowKind =
  /** A rolling window of five hours. */
  | 'five-hour'
  /** A weekly window over every model. */
  | 'weekly'
  /** A weekly window over one model family. */
  | 'weekly-model'
  /** A period the CLI does not name, or one this type does not classify. */
  | 'other'

/** How close a usage limit is to stopping requests. */
export type AgentQuotaState =
  /** Requests run. */
  | 'ok'
  /** Requests run and the CLI warns that the limit is near. */
  | 'warning'
  /** The CLI refuses requests until the window renews. */
  | 'reached'

/**
 * One usage limit of a subscription as its CLI reported it. It holds numbers and fixed words only: no account identity
 * and no output text of the CLI.
 */
export interface AgentQuotaWindow {
  readonly window: AgentQuotaWindowKind
  /** Share of the limit used, from 0 to 1; absent when the CLI reports no share. */
  readonly used?: number
  /** When the window renews, in milliseconds since the epoch; absent when the CLI reports no time. */
  readonly resetsAt?: number
  readonly state: AgentQuotaState
  /** When dsh received the report, in milliseconds since the epoch. */
  readonly observedAt: number
}

/**
 * A fixed read-only command that prints a CLI's usage limits, which `ctx.agentAccounts` runs only when the user asks for
 * it, with the same bounds as a status command.
 */
export interface AgentCliQuotaCommand {
  readonly kind: 'command'
  /**
   * Build the command, as {@link AgentCliAccountProvider.statusCommand} does.
   * @param signal - aborted when the registry unloads or the check's deadline elapses.
   * @returns the fixed command, or undefined when the CLI's executable is not installed.
   * @throws a `HarnessError` when the CLI is installed in a form the command cannot run, such as only a script on
   *   Windows; the registry reports `unreported` and logs only the error's `code`.
   */
  command(signal: AbortSignal): AgentCliStatusCommand | undefined | Promise<AgentCliStatusCommand | undefined>
  /**
   * Read the limits from one finished command. A throw is a provider defect that the registry logs by its `code` only.
   * @param output - the command's complete output and exit code.
   * @param observedAt - when the command finished, in milliseconds since the epoch, for each window's `observedAt`.
   * @returns the windows built only from recognized fields of the output; empty when it recognizes none.
   */
  read(output: AgentCliStatusOutput, observedAt: number): readonly AgentQuotaWindow[]
}

/** Where a CLI's usage limits come from. */
export type AgentCliQuotaSource =
  /**
   * The plugin reads the limits from the responses of its own requests and reports each one with
   * {@link AgentCliAccountHandle.reportQuota}; nothing runs to ask for them.
   */
  | { readonly kind: 'requests' }
  | AgentCliQuotaCommand

/** What the registry knows of one CLI's usage limits. */
export type AgentQuotaReport =
  /** Nothing yet: no request has reported a limit, or the command has not run since the last report expired. */
  | { readonly state: 'pending' }
  /** The windows whose period has not ended, each from its latest report. */
  | { readonly state: 'reported'; readonly windows: readonly AgentQuotaWindow[] }
  /** The command ran and reported no limit it recognizes, could not run, or did not finish. */
  | { readonly state: 'unreported' }

/** One CLI's usage limits as Settings receives them. */
export interface AgentQuotaView {
  /** `command` when the user can ask for the limits again with `refreshQuota` while the CLI's status is `signed-in`. */
  readonly source: AgentCliQuotaSource['kind']
  readonly report: AgentQuotaReport
}

/**
 * One agent CLI a plugin registers with `ctx.agentAccounts`. The registry reads the fields while the registration
 * lasts and calls the two methods only while it runs a status check.
 */
export interface AgentCliAccountProvider {
  /** The plugin instance name; unique among registered CLIs. */
  readonly id: AgentCliId
  /** The product name Settings shows, such as `Claude Code`. */
  readonly product: string
  /** The terminal command a user runs to sign in, which Settings shows as guidance; the Host never runs it. */
  readonly loginCommand: string
  /** The environment variable that moves the CLI's configuration folder, such as `CLAUDE_CONFIG_DIR`. */
  readonly configDirVariable: string
  /**
   * Whether the provider's effective run environment sets {@link configDirVariable}. The sign-in then lives in that
   * folder rather than the default one; the folder's path never leaves the provider.
   */
  readonly customConfigDir: boolean
  /**
   * Build the status command; the registry calls it once per check, before it starts a process. A provider that looks
   * its executable up for each run looks it up here the same way, so the check asks the CLI a run would start.
   * @param signal - aborted when the registry unloads or the check's deadline elapses, which end the wait for this
   *   lookup too.
   * @returns the fixed command, or undefined when the CLI's executable is not installed for this platform; the check
   *   then reports `not-installed`.
   */
  statusCommand(signal: AbortSignal): AgentCliStatusCommand | undefined | Promise<AgentCliStatusCommand | undefined>
  /**
   * Classify one finished status command; the registry calls it once per check, after the process has exited. A throw
   * is a provider defect: the check reports `unknown` and logs only the error's `code`.
   * @param output - the command's complete output and exit code.
   * @returns a new status object built only from recognized fields of the output.
   */
  readStatus(output: AgentCliStatusOutput): AgentAccountStatus
  /**
   * Where the subscription's usage limits come from; absent when the CLI reports none through an official channel.
   * A registration without one shows its product candidate's source: the candidate's usage command, which does not
   * depend on the plugin's environment, or a `requests` source whose report stays `pending`, since this registration's
   * requests report nothing.
   */
  readonly quota?: AgentCliQuotaSource
}

/** What a bundle adds for one agent CLI. */
export type AgentCliRole =
  /** The CLI answers model requests and appears in the model picker. */
  | 'route'
  /** A delegation tool hands the CLI tasks. */
  | 'subagent'

/** One switch that turns a use of an agent CLI on: a bundle and, when that bundle ships the CLI's row off, the row. */
export interface AgentCliActivation {
  /** The bundle's package name, as `pluginManager.setBundleEnabled` and `pluginManager.listBundles` take it. */
  readonly bundle: string
  /**
   * The id of the row that the bundle's patch inserts with `disabled: true`; that row is enabled after the bundle.
   * Absent when enabling the bundle starts the CLI's plugin.
   */
  readonly row?: string
  readonly role: AgentCliRole
  /** Whether the installation does not ship the bundle, so that enabling it first downloads and installs the package. */
  readonly onDemand: boolean
}

/**
 * A CLI from the catalog of known agent CLIs, registered with `ctx.agentAccounts.registerCandidate`. It stands for its
 * product while no loaded plugin registers a CLI of that product, and its status command uses dsh's own environment.
 */
export interface AgentCliCandidate extends AgentCliAccountProvider {
  /** The product's uses, in the order Settings shows them. */
  readonly activations: readonly AgentCliActivation[]
}

/** One registered CLI as Settings receives it. */
export interface AgentAccountEntry {
  readonly id: AgentCliId
  readonly product: string
  readonly loginCommand: string
  /** The variable name only; Settings never receives the folder it names. */
  readonly configDirVariable: string
  readonly customConfigDir: boolean
  readonly status: AgentAccountStatus
  /**
   * Present only on a catalog candidate: no loaded plugin registers a CLI of this product, and the status describes the
   * CLI that the candidate finds with dsh's own environment.
   */
  readonly candidate?: true
  /**
   * The product's uses from its catalog candidate, also on an entry that a loaded plugin registered; absent when no
   * candidate names the product.
   */
  readonly activations?: readonly AgentCliActivation[]
  /**
   * The subscription's usage limits; absent when the CLI reports none. The registry keeps them in memory only, so they
   * start over when the Host restarts.
   */
  readonly quota?: AgentQuotaView
}

/**
 * Every listed CLI, in registration order, except that the entries of a product that has a hidden candidate take that
 * candidate's place.
 */
export interface AgentAccountsView {
  readonly accounts: readonly AgentAccountEntry[]
}

/** The registration of one CLI, returned by `ctx.agentAccounts.register`. */
export interface AgentCliAccountHandle {
  /**
   * Explain a failed start or run of this CLI. Runs never wait for a status check: only after a failure does the
   * registry run the status command, with a check that starts after this call, so the answer is not a cached one.
   * @param cause - the original failure, kept as the returned error's `cause`.
   * @param detail - the failure as the model may read it; the returned error's message ends with it, so a failure that
   *   the sign-in did not cause stays visible.
   * @param signal - the caller's cancellation; it stops the wait, not a check other callers share.
   * @returns `AgentAccountError` with `AGENT_ACCOUNT_SIGNED_OUT` and `cause` when the CLI reports no sign-in; undefined
   *   when it reports any other status, after the handle is disposed, or when `signal` aborts first. Never rejects.
   */
  explainFailure(cause: unknown, detail: string, signal: AbortSignal): Promise<AgentAccountError | undefined>
  /**
   * Keep one usage limit that a request of this CLI reported, replacing the earlier report of the same `window`. A limit
   * that is not `reached` also drops every earlier one without `resetsAt`, which would otherwise never expire. The
   * registry ignores it unless the registration's `quota` source is `requests`, and after the handle is disposed.
   * @param window - the limit, built only from numbers and fixed words of the CLI's response.
   */
  reportQuota(window: AgentQuotaWindow): void
  /** Withdraw the CLI from Settings and drop its cached status; idempotent. */
  dispose(): void
}
