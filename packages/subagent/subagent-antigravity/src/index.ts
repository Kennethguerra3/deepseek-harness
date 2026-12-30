/**
 * Antigravity one-shot subagent provider. Every accepted run starts the official Antigravity CLI installed on this
 * computer in its headless mode, in the delegating Session's workspace; the CLI runs its own agent with the sign-in the
 * user created. While `ctx.agentAccounts` is loaded, the provider registers its CLI there, so Settings shows whether it
 * is signed in, and a run that fails while it is not names the sign-in command. Runs never wait for that check.
 *
 * @module @deepseek-ai/dsh-subagent-antigravity
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AgentCliAccountHandle, ClaudeCodeRouteAccountId } from '@deepseek-ai/dsh-agent-accounts'
import {
  assertUsableCwd, NO_START_CAPABILITIES, type ResolvedSubagentStartRequest, type SubagentCapabilities,
  type SubagentProvider, type SubagentRun,
} from '@deepseek-ai/dsh-subagent'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { AntigravityAccount } from './account.ts'
import { AntigravityRunError } from './failure.ts'
import { ANTIGRAVITY_MODES, startAntigravityRun, type AntigravityMode } from './run.ts'

export const name = 'subagent-antigravity'
export const inject = ['subagents', 'subprocess']

/** The id the Claude Code model route registers its sign-in under; a subagent provider must not take it. */
const RESERVED_PROVIDER_NAME: ClaudeCodeRouteAccountId = 'llm-claude-code'

/** A model slug, or a label such as `Gemini Helium (High)`; it cannot start like a command-line option. */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/ ()-]*$/u

/** CLI location, model, mode, output limits, environment, and process-release settings of one Antigravity provider. */
export interface Config {
  /**
   * Provider name on `ctx.subagents`; each mounted instance needs its own. `llm-claude-code` is rejected: the Claude
   * Code model route shows its sign-in in Settings under that id.
   */
  providerName: string
  /** The Antigravity CLI: an absolute path, or a name to look up on `PATH`. */
  executable: string
  /**
   * Model slug fixed for this instance, as `agy models` lists it; omitted to use the CLI's own setting. A value that
   * could be read as a command-line option is rejected.
   */
  model?: string
  /**
   * Execution mode fixed for this instance: `accept-edits` approves edits of workspace files, and `auto` also approves
   * what the CLI runs inside its terminal sandbox. Omitted for read-only runs: they cannot edit files, run commands,
   * open web pages, or call MCP tools, whatever the CLI's own settings allow, and end when they use another tool that
   * does more than read. Hooks the user or the workspace configured for the CLI run in every mode.
   */
  mode?: AntigravityMode
  /** Explicit environment entries layered over the credential-scrubbed parent environment. */
  env: Record<string, string>
  /** Grace in milliseconds between the termination tiers of a CLI process. */
  disposeGraceMs: number
  /** Longest event line accepted from the CLI, in UTF-16 code units; a run that exceeds it fails. */
  maxEventLength: number
  /** Longest answer text accepted from the CLI, in UTF-16 code units; a run that exceeds it fails. */
  maxAnswerLength: number
}

export const Config: z<Partial<Config>, Config> = z.object({
  providerName: z.string().min(1).default('antigravity'),
  executable: z.string().min(1).default('agy'),
  model: z.string().pattern(MODEL_PATTERN),
  mode: z.union([...ANTIGRAVITY_MODES]),
  env: z.dict(z.string()).default({}),
  disposeGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(3_000),
  maxEventLength: z.natural().min(1).default(8_388_608),
  maxAnswerLength: z.natural().min(1).default(1_048_576),
})

class AntigravityProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = NO_START_CAPABILITIES
  readonly inheritsParentContext = false
  readonly name: string
  /** This CLI's `ctx.agentAccounts` registration while that service is loaded. */
  account: AgentCliAccountHandle | undefined

  constructor(private readonly ctx: Context, private readonly config: Config) {
    this.name = config.providerName
  }

  async start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
    const { model, mode, env, disposeGraceMs, maxEventLength, maxAnswerLength } = this.config
    const { account } = this
    const cwd = assertUsableCwd('subagent-antigravity', 'child cwd', request.cwd)
    try {
      return await startAntigravityRun(request, {
        executable: await this.locate(request.signal),
        cwd,
        ...model === undefined ? {} : { model },
        ...mode === undefined ? {} : { mode },
        env,
        disposeGraceMs,
        limits: { maxEventLength, maxAnswerLength },
        spawn: spec => this.ctx.subprocess.spawn(spec),
        onError: (error, stopReason) => {
          this.ctx.logger.warn(`subagent-antigravity "${this.name}": run failed (${stopReason}): %o`, error)
        },
        account,
      })
    } catch (error: unknown) {
      // An invalid task and a cancellation stand as they are; only a failure of the CLI is worth explaining.
      if (!(error instanceof AntigravityRunError)) throw error
      this.ctx.logger.warn(`subagent-antigravity "${this.name}": start failed: %o`, error)
      if (!error.signInMayExplain) throw error
      throw await account?.explainFailure(error, error.message, request.signal) ?? error
    }
  }

  /**
   * The configured CLI's absolute path, looked up for each run so that installing it needs no restart.
   * @param signal - ends the lookup.
   * @returns the path.
   */
  async locate(signal: AbortSignal): Promise<string> {
    try {
      return await this.ctx.subprocess.resolveExecutable(this.config.executable, this.config.env, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      const category = error instanceof SubprocessExecutableNotFoundError ? 'executable-not-found' : 'process-start'
      throw new AntigravityRunError({ stage: 'initialize', category }, error)
    }
  }
}

/**
 * Register one Antigravity provider.
 * @param ctx - context carrying the subagent and subprocess services.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  if (config.providerName === RESERVED_PROVIDER_NAME) {
    throw /* plain-error: plugin configuration is rejected at composition, where no request failure owner exists. */ new Error(
      `subagent-antigravity: providerName must not be "${RESERVED_PROVIDER_NAME}", the id the Claude Code model route registers its sign-in under`,
    )
  }
  const provider = new AntigravityProvider(ctx, config)
  ctx.subagents.registerProvider(provider)
  ctx.inject(['agentAccounts'], (scope) => {
    scope.effect(() => {
      const handle = scope.agentAccounts.register(
        new AntigravityAccount(config.providerName, signal => provider.locate(signal), config.env, config.disposeGraceMs),
      )
      provider.account = handle
      return () => {
        provider.account = undefined
        handle.dispose()
      }
    }, `subagent-antigravity "${config.providerName}": agent account`)
  })
}
