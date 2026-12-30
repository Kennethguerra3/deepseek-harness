/**
 * What every Loader entry of this package does: register one CLI of the ACP catalog as a read-only model route on
 * `ctx.llm`, with its own configuration schema, and stop its processes when the row unloads. While `ctx.agentAccounts`
 * is loaded, the route also registers its CLI there under the row's plugin name, so Settings shows that the CLI this
 * route starts is installed.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/route
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subprocess'
import { DEFAULT_DISPOSE_EOF_GRACE_MS, DEFAULT_DISPOSE_GRACE_MS } from '@deepseek-ai/dsh-subagent-acp/run'
import { AcpAgentAccount } from '@deepseek-ai/dsh-subagent-acp-agents/account'
import {
  ACP_AGENTS, configuredEnvironmentProblem, MODEL_PATTERN, type AcpAgentName,
} from '@deepseek-ai/dsh-subagent-acp-agents/catalog'
import { locateAgent } from '@deepseek-ai/dsh-subagent-acp-agents/executable'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { registerRouteAccount } from './account.ts'
import { AcpAgentDriver } from './acp-driver.ts'
import { AgentCliAdapter } from './adapter.ts'
import { ContextSessionFolders } from './folders.ts'
import { ACP_ROUTE_INSTRUCTIONS } from './prompt.ts'

/** Services every route injects. */
export const ROUTE_INJECT = ['llm', 'subprocess', 'agents', 'workingDirectory']

/** Provider route id of each CLI on `ctx.llm`. */
export const PROVIDERS: Readonly<Record<AcpAgentName, string>> = {
  copilot: 'copilot-cli',
  grok: 'grok-cli',
  droid: 'droid-cli',
  opencode: 'opencode-cli',
}

/** Provider name of each CLI in the model picker, unless the configuration names another. */
const DISPLAY_NAMES: Readonly<Record<AcpAgentName, string>> = {
  copilot: 'GitHub Copilot (subscription)',
  grok: 'Grok (subscription)',
  droid: 'Factory Droid (subscription)',
  opencode: 'OpenCode (subscription)',
}

/** Configuration of one route, after its schema applied the defaults. */
export interface AgentCliRouteConfig {
  /** Provider name in the model picker; the CLI's product name with "(subscription)" unless configured. */
  displayName: string
  /**
   * The CLI: an absolute path, or a name to look up on `PATH`; omitted to look up its usual name. On Windows it must be
   * an `.exe` or `.com` file.
   */
  executable?: string
  /**
   * Model ids offered besides `default`, which uses the CLI's own setting. Each id reaches the CLI as it is written
   * and cannot start like a command-line option. Factory Droid accepts none.
   */
  models: string[]
  /**
   * Explicit environment entries layered over the credential-scrubbed parent environment. An entry that the route
   * sets itself to keep the CLI read-only, or that widens what the CLI may do, is rejected.
   */
  env: Record<string, string>
  /** Context window shown for every model, in tokens. */
  contextWindow: number
  /** Time in milliseconds for the CLI to finish on its own after its input closes, before it is terminated. */
  disposeEofGraceMs: number
  /** Grace in milliseconds between the termination tiers of a CLI process. */
  disposeGraceMs: number
  /** Longest protocol message accepted from the CLI, in bytes; a request that exceeds it fails. */
  maxMessageBytes: number
  /** Most answer text and tool-call ids kept for one request, in UTF-16 code units; a request that exceeds it fails. */
  maxOutputLength: number
}

/** What dsh does not control, shown with the settings of every route. */
const WARNING = 'Read-only: the CLI answers with its own tools for reading and searching the Session\'s folder, and '
  + 'dsh\'s tools are not available with these models. dsh\'s access mode does not reach the CLI. The CLI runs outside '
  + 'dsh\'s sandbox with your account\'s permissions; it still reads your own configuration for it, whose hooks, '
  + 'plugins, and MCP servers can start, and it can read files outside the folder. dsh ends a request in which the CLI '
  + 'reports a tool that does more than read, but the tool may already have run.'

/**
 * The configuration schema of one CLI's route.
 * @param agent - the CLI.
 * @returns a schema whose `displayName` defaults to the CLI's own, and whose `models` accepts no value for a CLI
 * that takes its model from its own setting only.
 */
export function routeConfig(agent: AcpAgentName): z<Partial<AgentCliRouteConfig>, AgentCliRouteConfig> {
  const models = agent === 'droid'
    ? z.never().description('Not accepted: choose the model in the CLI itself.')
    : z.array(z.string().pattern(MODEL_PATTERN)).default([])
  return z.object({
    displayName: z.string().min(1).default(DISPLAY_NAMES[agent]),
    executable: z.string().min(1),
    models,
    env: z.dict(z.string()).default({}),
    contextWindow: z.natural().min(1).default(128_000),
    disposeEofGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_DISPOSE_EOF_GRACE_MS),
    disposeGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_DISPOSE_GRACE_MS),
    maxMessageBytes: z.natural().min(1).default(8_388_608),
    maxOutputLength: z.natural().min(1).default(1_048_576),
  }).description(WARNING)
}

/** A configuration whose combination of fields no single field's schema can reject. */
function rejectConfig(reason: string): never {
  throw /* plain-error: plugin configuration is rejected at composition, where no request failure owner exists. */ new Error(
    `llm-agent-cli: ${reason}`,
  )
}

/**
 * Register the route's CLI with `ctx.agentAccounts` while that service is loaded. The id is the row's plugin name, the
 * row that the CLI catalog's activation of this route turns on, so its registration takes the place of the catalog's
 * candidate for the CLI. The check runs the command and environment of the route's own runs.
 * @param ctx - the route's context.
 * @param agentName - the CLI.
 * @param config - the route's executable, explicit environment, and termination grace.
 */
function registerAccount(ctx: Context, agentName: AcpAgentName, config: AgentCliRouteConfig): void {
  const agent = ACP_AGENTS[agentName]
  const plugin = routePlugin(agentName)
  registerRouteAccount(ctx, new AcpAgentAccount({
    providerName: plugin,
    agent: agentName,
    configuredEnv: config.env,
    env: { ...config.env, ...agent.launch(undefined).env },
    graceMs: config.disposeGraceMs,
    locate: signal => locateAgent(
      ctx.subprocess, { agent, configured: config.executable, env: config.env }, signal, process.platform,
    ),
  }))
}

/**
 * The plugin name of one CLI's Loader entry.
 * @param agentName - the CLI.
 * @returns `llm-agent-cli-<cli>`, which is also the id of the entry's row in `cordis.patch.yml`.
 */
export function routePlugin(agentName: AcpAgentName): string {
  return `llm-agent-cli-${agentName}`
}

/**
 * Register one CLI's route for the lifetime of its row.
 * @param ctx - context carrying the LLM runtime, the subprocess service, the Agent registry, and the working
 * directories.
 * @param agentName - the CLI, fixed by the Loader entry.
 * @param config - parsed configuration.
 */
export function applyRoute(ctx: Context, agentName: AcpAgentName, config: AgentCliRouteConfig): void {
  const agent = ACP_AGENTS[agentName]
  const problem = configuredEnvironmentProblem(agent, agent.launch(undefined), config.env)
  if (problem !== undefined) rejectConfig(problem)
  const provider = PROVIDERS[agentName]
  const { displayName } = config
  const lifetime = new AbortController()
  const driver = new AcpAgentDriver({
    agent,
    executable: config.executable,
    env: { ...config.env },
    limits: { maxMessageBytes: config.maxMessageBytes, maxOutputLength: config.maxOutputLength },
    disposeEofGraceMs: config.disposeEofGraceMs,
    disposeGraceMs: config.disposeGraceMs,
    subprocess: ctx.subprocess,
    lifetime: lifetime.signal,
    warn: (message) => { ctx.logger.warn(message) },
    platform: process.platform,
    environment: process.env,
  })
  ctx.effect(() => async () => {
    lifetime.abort()
    await driver.quiesce()
  }, `llm-agent-cli "${provider}": ${agent.product} processes`)
  ctx.llm.registerAdapter([provider], new AgentCliAdapter({
    displayName,
    driver,
    models: agentName === 'droid' ? [] : [...config.models],
    contextWindow: config.contextWindow,
    folders: new ContextSessionFolders(ctx, displayName, routePlugin(agentName)),
    instructions: ACP_ROUTE_INSTRUCTIONS,
  }))
  registerAccount(ctx, agentName, config)
}
