/**
 * Registers GitHub Copilot as a read-only subagent provider for this Loader row's lifetime.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/copilot
 */

import type { Context } from '@deepseek-ai/cordis'
import { AcpAgentConfig, applyAgent } from './provider.ts'

export const name = 'subagent-copilot'
export const inject = ['subagents', 'subprocess']

/** Location, limits, and environment of the GitHub Copilot CLI. */
export type Config = AcpAgentConfig
export const Config = AcpAgentConfig

/**
 * Register the GitHub Copilot provider.
 * @param ctx - the row's plugin context; its disposal removes the provider.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  applyAgent(ctx, 'copilot', config)
}
