/**
 * Read-only model route over Codex signed in with the user's ChatGPT plan. The row registers the provider `codex-cli`
 * on `ctx.llm`. Each request checks the sign-in with `codex login status`, then starts a new package-local
 * `codex app-server` in the Session's folder with its read-only sandbox, refuses every approval, and streams the
 * answer. While `ctx.agentAccounts` is loaded, the row also registers the Codex it runs there under `llm-codex`, so
 * Settings shows whether that Codex is signed in and how.
 *
 * @module @deepseek-ai/dsh-llm-codex
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-llm'
import { AgentCliAdapter, ContextSessionFolders, registerRouteAccount } from '@deepseek-ai/dsh-llm-agent-cli'
import type {} from '@deepseek-ai/dsh-subprocess'
import { CodexAccount } from '@deepseek-ai/dsh-subagent-codex/account'
import { DEFAULT_DISPOSE_GRACE_MS } from '@deepseek-ai/dsh-subagent-codex/run'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { CodexDriver } from './driver.ts'
import { CODEX_ROUTE_INSTRUCTIONS } from './instructions.ts'

export const name = 'llm-codex'
export const inject = ['llm', 'subprocess', 'agents', 'workingDirectory']

/** Provider route id on `ctx.llm`. */
const PROVIDER = 'codex-cli'

/** Display name, models, limits, and environment of the Codex route, after the schema applied the defaults. */
export interface Config {
  /** Provider name in the model picker. */
  displayName: string
  /** Codex model ids offered besides `default`, which uses Codex's own setting. */
  models: string[]
  /** Explicit environment entries layered over the credential-scrubbed parent environment, such as `CODEX_HOME`. */
  env: Record<string, string>
  /** Context window shown for every model, in tokens. */
  contextWindow: number
  /** Grace in milliseconds between the termination tiers of a Codex process. */
  disposeGraceMs: number
  /** Time in milliseconds that `codex login status` has to report the sign-in before a request fails. */
  statusTimeoutMs: number
  /** Most answer text kept for one request, in UTF-16 code units; a request that exceeds it fails. */
  maxOutputLength: number
}

/** What dsh does not control, shown with the settings of the route. */
const WARNING = 'Read-only: Codex answers in the Session\'s folder with its own tools, inside its read-only sandbox, and '
  + 'dsh\'s tools are not available with this model. dsh\'s access mode does not reach Codex. Codex still reads your own '
  + 'Codex configuration, whose MCP servers can start. dsh refuses every approval request and ends a request in which '
  + 'Codex starts a step that does more than read, but the step may already have run. Meant for your personal use on '
  + 'this computer, never as a hosted or commercial service.'

export const Config: z<Partial<Config>, Config> = z.object({
  displayName: z.string().min(1).default('Codex (subscription)'),
  models: z.array(z.string().min(1)).default([]),
  env: z.dict(z.string()).default({}),
  contextWindow: z.natural().min(1).default(128_000),
  disposeGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_DISPOSE_GRACE_MS),
  statusTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(15_000),
  maxOutputLength: z.natural().min(1).default(1_048_576),
}).description(WARNING)

/**
 * Register the Codex that the route runs with `ctx.agentAccounts` while that service is loaded. The id is the plugin
 * name, the row that the CLI catalog's activation of this route turns on, so its registration takes the place of the
 * catalog's candidate for Codex; the check runs `codex login status` through the same wrapper and environment as a
 * request.
 * @param ctx - the row's context.
 * @param config - the route's explicit environment and termination grace.
 */
function registerAccount(ctx: Context, config: Config): void {
  registerRouteAccount(ctx, new CodexAccount(name, { ...config.env }, config.disposeGraceMs))
}

/**
 * Register the Codex route for the lifetime of this row. Unloading the row aborts its requests and waits until every
 * Codex process it started has exited.
 * @param ctx - the row's context, carrying the LLM runtime, the subprocess service, the Agent registry, and the working
 * directories.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const lifetime = new AbortController()
  const driver = new CodexDriver({
    env: { ...config.env },
    disposeGraceMs: config.disposeGraceMs,
    statusTimeoutMs: config.statusTimeoutMs,
    maxOutputLength: config.maxOutputLength,
    subprocess: ctx.subprocess,
    lifetime: lifetime.signal,
    warn: (message) => { ctx.logger.warn(message) },
  })
  ctx.effect(() => async () => {
    lifetime.abort()
    await driver.quiesce()
  }, 'llm-codex: Codex processes')
  ctx.llm.registerAdapter([PROVIDER], new AgentCliAdapter({
    displayName: config.displayName,
    driver,
    models: [...config.models],
    contextWindow: config.contextWindow,
    folders: new ContextSessionFolders(ctx, config.displayName, name),
    instructions: CODEX_ROUTE_INSTRUCTIONS,
  }))
  registerAccount(ctx, config)
}
