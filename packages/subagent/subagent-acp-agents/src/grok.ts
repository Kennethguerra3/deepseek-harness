/**
 * Registers Grok Build as a read-only subagent provider for this Loader row's lifetime.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/grok
 */

import type { Context } from '@deepseek-ai/cordis'
import { AcpAgentConfig, applyAgent } from './provider.ts'

export const name = 'subagent-grok'
export const inject = ['subagents', 'subprocess']

/** Location, limits, and environment of the Grok Build CLI. */
export type Config = AcpAgentConfig
export const Config = AcpAgentConfig

/**
 * Register the Grok Build provider.
 * @param ctx - the row's plugin context; its disposal removes the provider.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  applyAgent(ctx, 'grok', config)
}
