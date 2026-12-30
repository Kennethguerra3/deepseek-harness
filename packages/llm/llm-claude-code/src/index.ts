/**
 * Claude Code model route. Registers the `claude-code` provider on `ctx.llm`; each request runs the Claude Code
 * CLI through the official Agent SDK, and the CLI authenticates with the session the user created with
 * `claude auth login`. The harness never reads or stores that session. While `ctx.agentAccounts` is loaded, the route
 * also registers its CLI there under `llm-claude-code`, so Settings shows whether the CLI is signed in and how, and
 * hands it the subscription usage limits that Claude Code reports during requests.
 *
 * @module @deepseek-ai/dsh-llm-claude-code
 */
import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-accounts'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subprocess'
import { RouteAccount } from './account.ts'
import { ClaudeCodeAdapter, PROVIDER } from './adapter.ts'
import { Config, resolveConfig, type ResolvedConfig } from './config.ts'
import { ClaudeCodeProcesses } from './process.ts'
import { QuotaRelay } from './quota.ts'
import { WorkDirectory } from './work-directory.ts'

export { Config } from './config.ts'
export const name = 'llm-claude-code'
export const inject = ['llm', 'subprocess']

/** Name prefix of the empty directory the CLI runs in. */
const WORK_DIRECTORY_PREFIX = 'dsh-claude-code-'

/**
 * Register the route's CLI with `ctx.agentAccounts` while that service is loaded, under an id the Claude Code
 * subagent provider does not use.
 * @param ctx - the route's context.
 * @param config - the route's executable, child environment, and termination grace.
 * @param quota - receives the registration, to which it hands the usage limits that requests report.
 */
function registerAccount(ctx: Context, config: ResolvedConfig, quota: QuotaRelay): void {
  ctx.inject(['agentAccounts'], (scope) => {
    scope.effect(() => {
      const handle = scope.agentAccounts.register(new RouteAccount(config))
      const detach = quota.attach(handle)
      return () => {
        detach()
        handle.dispose()
      }
    }, 'llm-claude-code: agent account')
  })
}

/**
 * Register the Claude Code route.
 * @param ctx - context carrying the LLM runtime and the subprocess service.
 * @param config - display name, CLI location, child environment, time limits, and model metadata.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  const lifetime = new AbortController()
  const processes = new ClaudeCodeProcesses(spec => ctx.subprocess.spawn(spec), resolved.disposeGraceMs)
  const directory = new WorkDirectory({
    create: () => mkdtemp(join(tmpdir(), WORK_DIRECTORY_PREFIX)),
    // A path that cannot be inspected cannot serve as a working directory either, so it counts as gone.
    exists: path => lstat(path).then(found => found.isDirectory(), () => false),
    remove: path => rm(path, { recursive: true, force: true }),
  })
  ctx.effect(() => async () => {
    lifetime.abort()
    await processes.quiesce()
    await directory.dispose()
  }, 'llm-claude-code: Claude Code processes and their working directory')
  const quota = new QuotaRelay(Date.now)
  registerAccount(ctx, resolved, quota)
  ctx.llm.registerAdapter([PROVIDER], new ClaudeCodeAdapter({
    sdk: { query },
    config: resolved,
    processes,
    lifetime: lifetime.signal,
    workDirectory: () => directory.path(),
    onTeardownFailure: (error) => {
      ctx.logger.warn('llm-claude-code: a Claude Code process could not be closed or observed: %o', error)
    },
    reportRateLimit: (info) => { quota.report(info) },
  }, Date.now))
}
