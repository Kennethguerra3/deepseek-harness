/**
 * Registers every agent CLI that official bundles run, Claude Code, Codex, Antigravity, GitHub Copilot, Grok Build,
 * Factory Droid, and OpenCode, as a candidate in `ctx.agentAccounts` for this plugin's lifetime. Settings then lists
 * each one with its status and the bundles that turn it on, even while those bundles are off; a loaded plugin of the
 * same product takes the candidate's place. A status check runs only the CLI's read-only status command, such as
 * `codex login status` or `copilot --version`, and only when Settings reads the list.
 *
 * @module @deepseek-ai/dsh-agent-cli-catalog
 */

import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-agent-accounts'
import type {} from '@deepseek-ai/dsh-subprocess'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { agentCliCandidates, locateRouteClaudeCode } from './candidates.ts'

export const name = 'agent-cli-catalog'
export const inject = ['agentAccounts', 'subprocess']

/** Process-release settings of the status commands. */
export interface Config {
  /** Grace in milliseconds between the termination tiers of a status command's process range. */
  statusGraceMs: number
}

export const Config: z<Partial<Config>, Config> = z.object({
  statusGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(3_000),
})

/**
 * Register the catalog's candidates.
 * @param ctx - the plugin context carrying `agentAccounts` and `subprocess`; its disposal withdraws every candidate.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const { resolve } = createRequire(import.meta.url)
  const candidates = agentCliCandidates({
    subprocess: ctx.subprocess,
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    graceMs: config.statusGraceMs,
    locateClaudeCode: () => locateRouteClaudeCode(resolve),
  })
  for (const candidate of candidates) {
    ctx.effect(() => ctx.agentAccounts.registerCandidate(candidate), `agent-cli-catalog: ${candidate.id}`)
  }
}
