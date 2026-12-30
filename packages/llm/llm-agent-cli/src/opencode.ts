/**
 * Registers OpenCode as a read-only model route for this Loader row's lifetime.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/opencode
 */

import type { Context } from '@deepseek-ai/cordis'
import { applyRoute, ROUTE_INJECT, routeConfig, type AgentCliRouteConfig } from './route.ts'

export const name = 'llm-agent-cli-opencode'
export const inject = ROUTE_INJECT

/** Display name, location, models, limits, and environment of the OpenCode CLI. */
export type Config = AgentCliRouteConfig
export const Config = routeConfig('opencode')

/**
 * Register the OpenCode route.
 * @param ctx - the row's plugin context; its disposal removes the route and ends its processes.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  applyRoute(ctx, 'opencode', config)
}
