/**
 * The registration of a route's CLI with `ctx.agentAccounts`, shared by the routes of this package and the Codex route.
 * The id is the route's plugin name, the row that the CLI catalog's activation of the route turns on. A subagent
 * provider whose `providerName` is that same name can hold the id first; the route then keeps answering, the Host log
 * records a warning, and Settings shows that provider's registration in the route's place.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/account
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AgentAccountErrorCode, AgentCliAccountHandle, AgentCliAccountProvider } from '@deepseek-ai/dsh-agent-accounts'
import { HarnessError } from '@deepseek-ai/dsh-error'

const DUPLICATE: AgentAccountErrorCode = 'AGENT_ACCOUNT_DUPLICATE'

/**
 * Register a route's CLI with `ctx.agentAccounts` while that service is loaded, and withdraw it when either unloads.
 * @param ctx - the route's context.
 * @param provider - the CLI, whose id is the route's plugin name.
 */
export function registerRouteAccount(ctx: Context, provider: AgentCliAccountProvider): void {
  ctx.inject(['agentAccounts'], (scope) => {
    scope.effect(() => {
      const handle = registerUnlessHeld(ctx, scope.agentAccounts, provider)
      return () => { handle?.dispose() }
    }, `${provider.id}: agent account`)
  })
}

/** The handle of the registration, or undefined with a warning when another registration holds the id. */
function registerUnlessHeld(
  ctx: Context,
  accounts: Context['agentAccounts'],
  provider: AgentCliAccountProvider,
): AgentCliAccountHandle | undefined {
  try {
    return accounts.register(provider)
  } catch (error: unknown) {
    // AGENT_ACCOUNT_DUPLICATE: a subagent provider named like the route took the id first; any other failure is not ours.
    // The route imports the registry only as types, so the shared HarnessError and the code identify the failure.
    if (!(error instanceof HarnessError) || error.code !== DUPLICATE) throw error
    ctx.logger.warn(
      `${provider.id}: Settings shows another registration under the id "${provider.id}" instead of this route's CLI; `
      + 'give the subagent provider of that name another providerName',
    )
    return undefined
  }
}
