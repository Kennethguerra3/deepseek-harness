/**
 * Claude Code sign-in status for `ctx.agentAccounts`: the native CLI that the official Agent SDK ships runs
 * `auth status --json`. Only `loggedIn`, `authMethod`, `apiKeySource`, and `subscriptionType` are parsed, and only the
 * classified method and plan name leave this module: `apiKeySource` decides the method and is then dropped, and the
 * email address, organization, and every other field are never read.
 *
 * @module @deepseek-ai/dsh-subagent-claude-code/account
 */

import { createRequire } from 'node:module'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type {
  AgentAccountStatus,
  AgentCliAccountProvider,
  AgentCliId,
  AgentCliStatusCommand,
  AgentCliStatusOutput,
} from '@deepseek-ai/dsh-agent-accounts'

const SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk'

/** Fixed read-only arguments; `auth login` and `auth logout` are never built here. */
export const CLAUDE_CODE_STATUS_ARGS = ['auth', 'status', '--json'] as const

/** Terminal command Settings shows to a signed-out user. */
export const CLAUDE_CODE_LOGIN_COMMAND = 'claude auth login'

/** The variable that moves the Claude Code configuration folder, where its sign-in lives. */
export const CLAUDE_CODE_CONFIG_DIR_VARIABLE = 'CLAUDE_CONFIG_DIR'

/** The key source `/login` reports for an API key it created from an Anthropic Console account. */
const LOGIN_MANAGED_KEY = '/login managed key'

/** A plan name is shown only when it is a short identifier such as `max` or `pro`. */
const PLAN_PATTERN = /^[a-z0-9_-]{1,32}$/iu

const authStatus = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional(),
  apiKeySource: z.string().nullish(),
  subscriptionType: z.string().nullish(),
})

/**
 * Whether the provider's effective run environment sets `CLAUDE_CONFIG_DIR` to a non-empty value. Names compare
 * case-insensitively, as Windows reads them; a deliberate lowercase twin on POSIX is implausible, as for the
 * subprocess service's own scrub.
 * @param env - the provider's explicit entries, layered over the scrubbed parent environment as for a run.
 * @returns whether runs use a configuration folder other than the default one.
 */
export function setsClaudeConfigDir(env: Readonly<Record<string, string>>): boolean {
  return Object.entries({ ...scrubbedParentEnv(), ...env })
    .some(([key, value]) => key.toUpperCase() === CLAUDE_CODE_CONFIG_DIR_VARIABLE && value.length > 0)
}

/**
 * A field of an untyped report object.
 * @param value - any value.
 * @param key - the field name.
 * @returns the field, or undefined when `value` is not an object holding it.
 */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value ? Reflect.get(value, key) : undefined
}

/**
 * Whether this Linux process links musl, by the test the official SDK uses: Node's diagnostic report names no glibc
 * runtime version.
 * @param platform - Node platform name; only Linux is checked.
 * @param report - Node's diagnostic report source; none means glibc, as for the SDK.
 * @returns true on a musl Linux host.
 */
export function runsOnMusl(platform: NodeJS.Platform, report: Pick<NodeJS.ProcessReport, 'getReport'> | undefined): boolean {
  if (platform !== 'linux' || report === undefined) return false
  return field(field(report.getReport(), 'header'), 'glibcVersionRuntime') === undefined
}

/**
 * Platform package suffixes the official SDK tries for its native CLI, in its order.
 * @param platform - Node platform name.
 * @param arch - Node architecture name.
 * @param musl - whether a Linux host links musl, which the SDK then tries first.
 * @returns suffixes of `@anthropic-ai/claude-agent-sdk-<suffix>`.
 */
function platformSuffixes(platform: NodeJS.Platform, arch: string, musl: boolean): string[] {
  if (platform === 'linux') {
    const glibcSuffix = `linux-${arch}`
    const muslSuffix = `${glibcSuffix}-musl`
    return musl ? [muslSuffix, glibcSuffix] : [glibcSuffix, muslSuffix]
  }
  if (platform === 'android') return [`linux-${arch}-android`]
  return [`${platform}-${arch}`]
}

/**
 * Locate the native Claude Code CLI the way the official SDK does: through the SDK's own optional platform package, in
 * the SDK's order, skipping a package that fails to resolve for any reason, so the status describes the same binary a
 * run starts.
 * @param resolve - module resolution anchored at the SDK package.
 * @param platform - Node platform name.
 * @param arch - Node architecture name.
 * @param musl - whether a Linux host links musl, from {@link runsOnMusl}.
 * @returns the absolute executable path, or undefined when no platform package resolves.
 */
export function resolveClaudeCodeExecutable(
  resolve: (specifier: string) => string,
  platform: NodeJS.Platform,
  arch: string,
  musl: boolean,
): string | undefined {
  const binary = platform === 'win32' ? 'claude.exe' : 'claude'
  for (const suffix of platformSuffixes(platform, arch, musl)) {
    try {
      return resolve(`${SDK_PACKAGE}-${suffix}/${binary}`)
    } catch (_candidateUnresolved) {
      // A missing or unreadable platform package leaves the next candidate to try, as in the SDK.
    }
  }
  return undefined
}

/**
 * Locate the native Claude Code CLI installed for this process's platform.
 * @returns the absolute executable path, or undefined when the SDK has no platform package here.
 * @throws when the SDK package itself does not resolve.
 */
export function claudeCodeExecutable(): string | undefined {
  const sdk = createRequire(import.meta.url).resolve(SDK_PACKAGE)
  return resolveClaudeCodeExecutable(
    createRequire(sdk).resolve, process.platform, process.arch, runsOnMusl(process.platform, process.report),
  )
}

/**
 * Classify `claude auth status --json` output by its JSON alone; the exit code only repeats `loggedIn`. A `claude.ai`
 * sign-in is a subscription only without an `apiKeySource`: `/login` with an Anthropic Console account also reports
 * `claude.ai`, with a managed API key that bills the Console account.
 * @param output - the command's complete output.
 * @returns `signed-in` with the subscription or API key method and the plan name, `signed-in` without a method for a
 *   key source this function does not recognize, `signed-out`, or `unknown` for output that is not the documented JSON
 *   object.
 */
export function readClaudeCodeStatus(output: AgentCliStatusOutput): AgentAccountStatus {
  let json: unknown
  try {
    json = JSON.parse(output.stdout)
  } catch (_notJson) {
    return { state: 'unknown' }
  }
  const parsed = authStatus.safeParse(json)
  if (!parsed.success) return { state: 'unknown' }
  const { loggedIn, authMethod, apiKeySource, subscriptionType } = parsed.data
  if (!loggedIn) return { state: 'signed-out' }
  if (authMethod === 'api_key') return { state: 'signed-in', method: 'api-key' }
  if (authMethod !== 'claude.ai') return { state: 'signed-in' }
  if (apiKeySource === LOGIN_MANAGED_KEY) return { state: 'signed-in', method: 'api-key' }
  if (typeof apiKeySource === 'string') return { state: 'signed-in' }
  if (typeof subscriptionType === 'string' && PLAN_PATTERN.test(subscriptionType)) {
    return { state: 'signed-in', method: 'subscription', plan: subscriptionType }
  }
  return { state: 'signed-in', method: 'subscription' }
}

/** One Claude Code provider's CLI, registered under its provider name with the provider's own run environment. */
export class ClaudeCodeAccount implements AgentCliAccountProvider {
  readonly id: AgentCliId
  readonly product = 'Claude Code'
  readonly loginCommand = CLAUDE_CODE_LOGIN_COMMAND
  readonly configDirVariable = CLAUDE_CODE_CONFIG_DIR_VARIABLE
  readonly customConfigDir: boolean

  /**
   * @param providerName - the subagent provider name.
   * @param env - the provider's explicit run environment entries.
   * @param graceMs - the provider's termination grace.
   * @param locate - finds the native CLI, as {@link claudeCodeExecutable} does; each status check calls it, so a broken
   *   install fails that check and never the registration.
   */
  constructor(
    providerName: string,
    private readonly env: Readonly<Record<string, string>>,
    private readonly graceMs: number,
    private readonly locate: () => string | undefined,
  ) {
    this.id = brandString<AgentCliId>(providerName)
    this.customConfigDir = setsClaudeConfigDir(env)
  }

  /** @returns `claude auth status --json` with the provider's environment, or undefined without a native CLI. */
  statusCommand(): AgentCliStatusCommand | undefined {
    const executable = this.locate()
    if (executable === undefined) return undefined
    return { argv: [executable, ...CLAUDE_CODE_STATUS_ARGS], env: this.env, graceMs: this.graceMs }
  }

  /**
   * @param output - the status command's output.
   * @returns the classified status.
   */
  readStatus(output: AgentCliStatusOutput): AgentAccountStatus {
    return readClaudeCodeStatus(output)
  }
}
