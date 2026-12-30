/**
 * Registers GitHub Copilot as a read-only model route for this Loader row's lifetime.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/copilot
 */

import type { Context } from '@deepseek-ai/cordis'
import { applyRoute, ROUTE_INJECT, routeConfig, type AgentCliRouteConfig } from './route.ts'

export const name = 'llm-agent-cli-copilot'
export const inject = ROUTE_INJECT

/** Display name, location, models, limits, and environment of the GitHub Copilot CLI. */
export type Config = AgentCliRouteConfig
export const Config = routeConfig('copilot')

/**
 * Register the GitHub Copilot route.
 * @param ctx - the row's plugin context; its disposal removes the route and ends its processes.
 * @param config - parsed plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  applyRoute(ctx, 'copilot', config)
}
