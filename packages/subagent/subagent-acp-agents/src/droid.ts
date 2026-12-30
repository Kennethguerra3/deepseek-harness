/**
 * Registers Factory Droid as a read-only subagent provider for this Loader row's lifetime. Written from
 * its documentation; no version was run.
 *
 * @module @deepseek-ai/dsh-subagent-acp-agents/droid
 */

import type { Context } from '@deepseek-ai/cordis'
import { applyAgent, FixedModelConfig } from './provider.ts'

export const name = 'subagent-droid'
export const inject = ['subagents', 'subprocess']

/** Location, limits, and environment of the Factory Droid CLI. */
export type Config = FixedModelConfig
export const Config = FixedModelConfig

/**
 * Register the Factory Droid provider.
 * @param ctx - the row's plugin context; its disposal removes the provider.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  applyAgent(ctx, 'droid', config)
}
