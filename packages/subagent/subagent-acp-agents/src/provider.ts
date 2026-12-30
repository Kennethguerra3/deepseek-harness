/**
 * The provider that every Loader entry of this package registers: it starts the installed CLI in the delegating
 * Session's workspace with the command line and environment its catalog entry fixes. While `ctx.agentAccounts` is
 * loaded, it registers the CLI there, so Settings shows whether it is installed.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/provider
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ClaudeCodeRouteAccountId } from '@deepseek-ai/dsh-agent-accounts'
import {
  assertUsableCwd, NO_START_CAPABILITIES, type ResolvedSubagentStartRequest, type SubagentCapabilities,
  type SubagentProvider, type SubagentRun,
} from '@deepseek-ai/dsh-subagent'
import { DEFAULT_DISPOSE_EOF_GRACE_MS, DEFAULT_DISPOSE_GRACE_MS, startAcpRun } from '@deepseek-ai/dsh-subagent-acp/run'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { AcpAgentAccount } from './account.ts'
import { ACP_AGENTS, type AcpAgentDefinition, type AcpAgentName } from './catalog.ts'
import { locateAgent } from './executable.ts'
import { AcpAgentError } from './failure.ts'

/** The id the Claude Code model route registers its sign-in under; a subagent provider must not take it. */
const RESERVED_PROVIDER_NAME: ClaudeCodeRouteAccountId = 'llm-claude-code'

/** A model id such as `provider/model-1.5`; it cannot start like a command-line option. */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u

/** The location and model of one CLI, and the output limits, environment, and process-release settings of its provider. */
export interface AcpAgentConfig {
  /**
   * Provider name on `ctx.subagents`; omitted to use the CLI's name in the catalog. Each mounted instance needs its own.
   * `llm-claude-code` is rejected: the Claude Code model route shows its sign-in in Settings under that id.
   */
  providerName?: string
  /**
   * The CLI: an absolute path, or a name to look up on `PATH`; omitted to look up its usual name. On Windows it must be
   * an `.exe` or `.com` file.
   */
  executable?: string
  /**
   * Model fixed for this instance; omitted to use the CLI's own setting. Rejected for Factory Droid, and when the value
   * could be read as a command-line option.
   */
  model?: string
  /**
   * Explicit environment entries layered over the credential-scrubbed parent environment. An entry that the provider
   * sets itself to keep the CLI read-only, or that widens what the CLI may do, is rejected.
   */
  env: Record<string, string>
  /** Time in milliseconds for the CLI to finish on its own after its input closes, before it is terminated. */
  disposeEofGraceMs: number
  /** Grace in milliseconds between the termination tiers of a CLI process. */
  disposeGraceMs: number
  /** Longest protocol message accepted from the CLI, in bytes; a run that exceeds it fails. */
  maxMessageBytes: number
  /** Most answer text and tool-call ids kept for one run, in UTF-16 code units; a run that exceeds it fails. */
  maxOutputLength: number
}

/** Fields of a CLI whose model dsh can select. */
const modelFields = {
  providerName: z.string().min(1),
  executable: z.string().min(1),
  model: z.string().pattern(MODEL_PATTERN),
  env: z.dict(z.string()).default({}),
  disposeEofGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_DISPOSE_EOF_GRACE_MS),
  disposeGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_DISPOSE_GRACE_MS),
  maxMessageBytes: z.natural().min(1).default(8_388_608),
  maxOutputLength: z.natural().min(1).default(1_048_576),
}

/** What dsh does not control, shown with the settings of every CLI. */
const WARNING = 'The CLI runs outside dsh\'s sandbox with your account\'s permissions. dsh offers it only tools that read, '
  + 'and ends a run that reports any other tool. The CLI still reads your own configuration for it, whose hooks, plugins, '
  + 'and MCP servers can start, and it can read files outside the workspace.'

/** Configuration of a CLI whose model dsh can select. */
export const AcpAgentConfig: z<Partial<AcpAgentConfig>, AcpAgentConfig> = z.object(modelFields).description(WARNING)

/** Configuration of a CLI that takes its model from its own setting only. */
export type FixedModelConfig = Omit<AcpAgentConfig, 'model'>

/** Fields of such a CLI; `model` accepts no value, so that one copied from another row is not silently ignored. */
const fixedModelFields: Record<string, z> = {
  ...modelFields,
  model: z.never().description('Not accepted: choose the model in the CLI itself.'),
}

/** Schema for {@link FixedModelConfig}. */
export const FixedModelConfig = z.object(fixedModelFields).description(WARNING) as z<Partial<FixedModelConfig>, FixedModelConfig>

/** A configuration whose combination of fields no single field's schema can reject. */
function rejectConfig(reason: string): never {
  throw /* plain-error: plugin configuration is rejected at composition, where no request failure owner exists. */ new Error(
    `subagent-acp-agents: ${reason}`,
  )
}

/**
 * The error code behind a guarded run's failure. Its message holds only safe facts, but the cause can quote the task,
 * a path, or the account, so nothing else of the cause is logged.
 */
function causeCode({ cause }: Error): string {
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined
  const isCode = typeof code === 'number' || (typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/u.test(code))
  return isCode ? ` (code: ${code})` : ''
}

/** The names in upper case: Windows matches them without case, so `copilot_allow_all` is the same variable there. */
function variableNames(env: Readonly<Record<string, string>>): ReadonlySet<string> {
  return new Set(Object.keys(env).map(name => name.toUpperCase()))
}

/** The first entry that can widen what the CLI may do, by the name it has in the environment. */
function unsafeVariable(agent: AcpAgentDefinition, env: Readonly<NodeJS.ProcessEnv>): string | undefined {
  return Object.entries(env).find(([key, value]) => value !== undefined && agent.unsafeVariables.includes(key.toUpperCase()))?.[0]
}

class AcpAgentProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = NO_START_CAPABILITIES
  readonly inheritsParentContext = false
  /** The complete environment entries of a run; the fixed ones win. */
  readonly env: Readonly<Record<string, string>>
  private readonly agent: AcpAgentDefinition
  private readonly args: readonly string[]

  constructor(
    readonly name: string, private readonly ctx: Context, agent: AcpAgentName, private readonly config: AcpAgentConfig,
  ) {
    this.agent = ACP_AGENTS[agent]
    const launch = this.agent.launch(config.model)
    this.args = launch.args
    this.env = { ...config.env, ...launch.env }
    const fixed = variableNames(launch.env)
    const conflict = Object.keys(config.env).find(key => fixed.has(key.toUpperCase()))
    if (conflict !== undefined) rejectConfig(`env must not set ${conflict}, which keeps ${this.agent.product} read-only`)
    const unsafe = unsafeVariable(this.agent, config.env)
    if (unsafe !== undefined) rejectConfig(`env must not set ${unsafe}, which can let ${this.agent.product} do more than read`)
  }

  async start(request: ResolvedSubagentStartRequest): Promise<SubagentRun> {
    const { disposeEofGraceMs, disposeGraceMs, maxMessageBytes, maxOutputLength } = this.config
    const cwd = assertUsableCwd('subagent-acp-agents', 'child cwd', request.cwd)
    this.assertSafeEnvironment()
    return startAcpRun(request, {
      product: this.agent.product,
      signInCommand: this.agent.loginCommand,
      command: await this.locate(request.signal),
      args: [...this.args],
      cwd,
      permission: 'reject',
      guard: {
        allowedToolKinds: ['read', 'search'],
        requiredConfig: this.agent.requiredConfig,
        maxMessageBytes,
        maxOutputLength,
      },
      env: { ...this.env },
      disposeEofGraceMs,
      disposeGraceMs,
      spawn: spec => this.ctx.subprocess.spawn(spec),
      onError: (error, stopReason) => {
        this.ctx.logger.warn(`subagent-acp-agents "${this.name}": run failed (${stopReason}): ${error.message}${causeCode(error)}`)
      },
    })
  }

  /** A run inherits dsh's environment. Fail instead of dropping the variable, which the user set on purpose. */
  private assertSafeEnvironment(): void {
    // The configuration holds none of these names, so no configured entry replaces an inherited one.
    const unsafe = unsafeVariable(this.agent, process.env)
    if (unsafe === undefined) return
    throw new AcpAgentError(
      `subagent-acp-agents: dsh's environment sets ${unsafe}, which can let ${this.agent.product} do more than read. `
      + 'Ask the user to remove it and restart dsh; do not change it yourself.',
      'ACP_AGENT_UNSAFE_ENVIRONMENT',
    )
  }

  /**
   * @param signal - ends the lookup.
   * @returns the configured CLI's absolute path.
   */
  locate(signal: AbortSignal): Promise<string> {
    const { executable, env } = this.config
    return locateAgent(this.ctx.subprocess, { agent: this.agent, configured: executable, env }, signal, process.platform)
  }
}

/**
 * Register the provider of one CLI for the lifetime of its row.
 * @param ctx - context carrying the subagent and subprocess services.
 * @param agent - the CLI, fixed by the Loader entry.
 * @param config - parsed plugin configuration.
 */
export function applyAgent(ctx: Context, agent: AcpAgentName, config: AcpAgentConfig): void {
  const providerName = config.providerName ?? agent
  if (providerName === RESERVED_PROVIDER_NAME) {
    rejectConfig(`providerName must not be "${RESERVED_PROVIDER_NAME}", the id the Claude Code model route registers its sign-in under`)
  }
  const provider = new AcpAgentProvider(providerName, ctx, agent, config)
  ctx.subagents.registerProvider(provider)
  ctx.inject(['agentAccounts'], (scope) => {
    scope.effect(() => {
      const handle = scope.agentAccounts.register(new AcpAgentAccount({
        providerName,
        agent,
        configuredEnv: config.env,
        env: provider.env,
        graceMs: config.disposeGraceMs,
        locate: signal => provider.locate(signal),
      }))
      return () => { handle.dispose() }
    }, `subagent-acp-agents "${providerName}": agent account`)
  })
}
