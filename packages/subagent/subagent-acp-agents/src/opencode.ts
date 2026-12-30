/**
 * Registers OpenCode as a read-only subagent provider for this Loader row's lifetime.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/opencode
 */

import type { Context } from '@deepseek-ai/cordis'
import { AcpAgentConfig, applyAgent } from './provider.ts'

export const name = 'subagent-opencode'
export const inject = ['subagents', 'subprocess']

/** Location, limits, and environment of the OpenCode CLI. */
export type Config = AcpAgentConfig
export const Config = AcpAgentConfig

/**
 * Register the OpenCode provider.
 * @param ctx - the row's plugin context; its disposal removes the provider.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  applyAgent(ctx, 'opencode', config)
}
