/**
 * The plugin registers the catalog's candidates with `ctx.agentAccounts` for its lifetime, and a loaded plugin of the
 * same product takes a candidate's place. Every lookup and status command goes to a scripted subprocess service.
 */

import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it, onTestFinished } from 'vitest'
import AgentAccounts, { type AgentCliId } from '@deepseek-ai/dsh-agent-accounts'
import { claudeCodeExecutable } from '@deepseek-ai/dsh-agent-accounts/claude-code'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { ScriptedSubprocess } from '../../agent-accounts/tests/scripted-subprocess.ts'
import { locateRouteClaudeCode } from '../src/candidates.ts'
import * as catalog from '../src/index.ts'

/** Finds no CLI on PATH, so only the Claude Code candidate, which the route's Agent SDK ships, starts a command. */
class NothingOnPath extends ScriptedSubprocess {
  override resolveExecutable(command: string): Promise<string> {
    return Promise.reject(new SubprocessExecutableNotFoundError(`${command} was not found`))
  }
}

async function harness() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(NothingOnPath)
  await ctx.plugin(AgentAccounts)
  const subprocess = ctx.get('subprocess') as NothingOnPath
  subprocess.respond = (process) => {
    process.reply({ stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }) })
  }
  const fiber = ctx.plugin(catalog, {})
  await fiber.await()
  return { ctx, fiber, subprocess }
}

describe('the plugin', () => {
  it('validates its configuration with an explicit default', () => {
    expect(catalog.Config({})).toEqual({ statusGraceMs: 3_000 })
    expect(() => catalog.Config({ statusGraceMs: 0 })).toThrow()
  })

  it('lists every catalog CLI as a candidate until it unloads', async () => {
    const { ctx, fiber, subprocess } = await harness()
    const { accounts } = await ctx.agentAccounts.list()
    expect(accounts.map(entry => [entry.id, entry.candidate, entry.status.state])).toEqual([
      ['catalog:claude-code', true, 'signed-in'],
      ['catalog:codex', true, 'not-installed'],
      ['catalog:antigravity', true, 'not-installed'],
      ['catalog:copilot', true, 'not-installed'],
      ['catalog:grok', true, 'not-installed'],
      ['catalog:droid', true, 'not-installed'],
      ['catalog:opencode', true, 'not-installed'],
    ])
    expect(subprocess.processes.map(process => process.spec.argv.slice(1))).toEqual([['--setting-sources=', 'auth', 'status', '--json']])
    expect(subprocess.processes[0]!.spec.graceMs).toBe(3_000)
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
  })

  it('gives a candidate\'s place and activations to a loaded plugin of its product', async () => {
    const { ctx } = await harness()
    const codex = brandString<AgentCliId>('codex')
    ctx.agentAccounts.register({
      id: codex, product: 'Codex', loginCommand: 'codex login', configDirVariable: 'CODEX_HOME', customConfigDir: false,
      statusCommand: () => ({ argv: ['/bundle/codex', 'login', 'status'], env: {}, graceMs: 50 }),
      readStatus: () => ({ state: 'signed-in', method: 'subscription' }),
    })
    const { accounts } = await ctx.agentAccounts.list()
    expect(accounts[1]).toEqual({
      id: codex, product: 'Codex', loginCommand: 'codex login', configDirVariable: 'CODEX_HOME', customConfigDir: false,
      status: { state: 'signed-in', method: 'subscription' },
      activations: [
        { bundle: '@deepseek-ai/dsh-llm-codex', row: 'llm-codex', role: 'route', onDemand: true },
        { bundle: '@deepseek-ai/dsh-subagent-codex', role: 'subagent', onDemand: true },
      ],
    })
    expect(accounts.map(entry => entry.id)).not.toContain('catalog:codex')
  })

  it('keeps the model route of an ACP CLI on the entry of the subagent provider that replaces it', async () => {
    const { ctx } = await harness()
    const copilot = brandString<AgentCliId>('subagent-copilot')
    ctx.agentAccounts.register({
      id: copilot, product: 'GitHub Copilot', loginCommand: 'copilot login', configDirVariable: 'COPILOT_HOME',
      customConfigDir: false,
      statusCommand: () => ({ argv: ['/bundle/copilot', '--version'], env: {}, graceMs: 50 }),
      readStatus: () => ({ state: 'unverifiable' }),
    })
    const { accounts } = await ctx.agentAccounts.list()
    expect(accounts[3]).toMatchObject({
      id: copilot,
      activations: [
        { bundle: '@deepseek-ai/dsh-llm-agent-cli', row: 'llm-agent-cli-copilot', role: 'route', onDemand: false },
        { bundle: '@deepseek-ai/dsh-subagent-acp-agents', row: 'subagent-copilot', role: 'subagent', onDemand: false },
      ],
    })
  })
})

describe('locateRouteClaudeCode', () => {
  it('finds the CLI of the Agent SDK beside the model route\'s package', () => {
    const { resolve } = createRequire(import.meta.url)
    const located = locateRouteClaudeCode(resolve)
    expect(located).toBe(claudeCodeExecutable(resolve('@deepseek-ai/dsh-llm-claude-code/package.json')))
    expect(located).toMatch(/claude(?:\.exe)?$/u)
  })

  it('reports no CLI while the route\'s package is not installed', () => {
    const missing = (specifier: string): string => {
      throw Object.assign(new Error(`Cannot find module ${specifier}`), { code: 'MODULE_NOT_FOUND' })
    }
    expect(locateRouteClaudeCode(missing)).toBeUndefined()
  })
})
