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
}

/** Every registered CLI, in registration order. */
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
  /** Withdraw the CLI from Settings and drop its cached status; idempotent. */
  dispose(): void
}
