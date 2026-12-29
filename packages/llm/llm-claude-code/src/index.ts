/**
 * Claude Code model route. Registers the `claude-code` provider on `ctx.llm`; each request runs the Claude Code
 * CLI through the official Agent SDK, and the CLI authenticates with the session the user created with
 * `claude auth login`. The harness never reads or stores that session.
 *
 * @module @deepseek-ai/dsh-llm-claude-code
 */
import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subprocess'
import { ClaudeCodeAdapter, PROVIDER } from './adapter.ts'
import { Config, resolveConfig } from './config.ts'
import { ClaudeCodeProcesses } from './process.ts'
import { WorkDirectory } from './work-directory.ts'

export { Config } from './config.ts'
export const name = 'llm-claude-code'
export const inject = ['llm', 'subprocess']

/** Name prefix of the empty directory the CLI runs in. */
const WORK_DIRECTORY_PREFIX = 'dsh-claude-code-'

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
  ctx.llm.registerAdapter([PROVIDER], new ClaudeCodeAdapter({
    sdk: { query },
    config: resolved,
    processes,
    lifetime: lifetime.signal,
    workDirectory: () => directory.path(),
    onTeardownFailure: (error) => {
      ctx.logger.warn('llm-claude-code: a Claude Code process could not be closed or observed: %o', error)
    },
  }, Date.now))
}
