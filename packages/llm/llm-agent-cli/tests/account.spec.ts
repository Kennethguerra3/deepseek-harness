import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentAccounts, { type AgentCliAccountProvider } from '@deepseek-ai/dsh-agent-accounts'
import { HarnessError } from '@deepseek-ai/dsh-error'
import SubprocessRuntime from '@deepseek-ai/dsh-subprocess'
import { AcpAgentAccount } from '@deepseek-ai/dsh-subagent-acp-agents/account'
import { registerRouteAccount } from '../src/account.ts'

/**
 * The registration of a route's CLI with `ctx.agentAccounts`: it lasts while both are loaded, it leaves the id to a
 * registration that holds it with a warning, and it leaves any other failure to Cordis.
 */

const ID = 'llm-agent-cli-copilot'

/** Copilot under `providerName`, not installed, so that a list runs no process. */
function copilot(providerName: string): AgentCliAccountProvider {
  return new AcpAgentAccount({
    providerName, agent: 'copilot', configuredEnv: {}, env: {}, graceMs: 40,
    locate: () => Promise.reject(new HarnessError('not installed', 'ACP_AGENT_NOT_INSTALLED')),
  })
}

/** The registry needs a subprocess service; no CLI here is installed, so none starts. */
class NoSubprocess extends SubprocessRuntime {
  override resolveExecutable(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }

  override terminalEnvironment(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }

  override spawn(): never {
    throw new Error('unused')
  }

  override spawnTerminal(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }
}

/** A context with the registry, and every warning it logs. */
async function registry(Accounts: typeof AgentAccounts = AgentAccounts) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(NoSubprocess)
  await ctx.plugin(Accounts, {})
  const warn = vi.spyOn(ctx.logger, 'warn')
  return { ctx, warn }
}

/** Mount a route that registers `provider`. */
function route(ctx: Context, provider: AgentCliAccountProvider) {
  return ctx.plugin({ name: 'route', apply: (scope: Context) => { registerRouteAccount(scope, provider) } })
}

describe('registerRouteAccount', () => {
  it('registers the CLI under its id while the route and the registry are loaded', async () => {
    const { ctx, warn } = await registry()
    const fiber = await route(ctx, copilot(ID))
    expect(await ctx.agentAccounts.list()).toMatchObject({ accounts: [{ id: ID, status: { state: 'not-installed' } }] })
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
    expect(warn).not.toHaveBeenCalled()
  })

  it('leaves the id to a subagent provider that holds it, keeps that registration, and says so in the log', async () => {
    const { ctx, warn } = await registry()
    const held = ctx.agentAccounts.register(copilot(ID))
    const fiber = await route(ctx, copilot(ID))
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `${ID}: Settings shows another registration under the id "${ID}" instead of this route's CLI; `
      + 'give the subagent provider of that name another providerName',
    )
    await fiber.dispose()
    expect((await ctx.agentAccounts.list()).accounts.map(entry => entry.id)).toEqual([ID])
    held.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
  })

  it('leaves any other failure to Cordis, which logs it', async () => {
    class BrokenAccounts extends AgentAccounts {
      override register(): never {
        throw new Error('registry broken')
      }
    }
    const { ctx, warn } = await registry(BrokenAccounts)
    const logged: unknown[][] = []
    onTestFinished(ctx.logger.exporter({ levels: { default: 1 }, export: ({ args }) => { logged.push(args) } }))
    await route(ctx, copilot(ID))
    await vi.waitFor(() => { expect(logged.flat()).toContainEqual(expect.objectContaining({ message: 'registry broken' })) })
    expect(warn).not.toHaveBeenCalled()
  })
})
