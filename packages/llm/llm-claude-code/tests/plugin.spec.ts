/** The mounted plugin serves a request through `LlmRuntime` and leaves no process or directory behind when disposed. */
import { existsSync, rmSync } from 'node:fs'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentAccounts from '@deepseek-ai/dsh-agent-accounts'
import { ClaudeCodeAccount, claudeCodeExecutable } from '@deepseek-ai/dsh-agent-accounts/claude-code'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import SubprocessRuntime, { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { PROVIDER } from '../src/adapter.ts'
import { childEnvironment, overlayEntries } from '../src/environment.ts'
import type { ClaudeCodeSdk } from '../src/query.ts'
import * as Plugin from '../src/index.ts'
import { ScriptedSubprocess } from '../../../subagent/agent-accounts/tests/scripted-subprocess.ts'
import { collect, fakeSdk, fakeSpawner, message, textReply } from './fakes.ts'
import type { FakeChild, Script, SpawnerBehavior } from './fakes.ts'

const sdk = vi.hoisted(() => ({ current: undefined as ClaudeCodeSdk | undefined }))
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (params: Parameters<ClaudeCodeSdk['query']>[0]) => {
    if (sdk.current === undefined) throw new Error('no scripted SDK')
    return sdk.current.query(params)
  },
}))

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  sdk.current = undefined
})

/**
 * A context with the LLM runtime, a recording subprocess service, and the plugin over a scripted SDK; with `withAccounts`,
 * also the account registry, whose status checks run against the same recording service and end at a 1 ms deadline.
 */
async function mounted(scripts: Script[], behavior: SpawnerBehavior = {}, withAccounts = false) {
  const fake = fakeSdk(...scripts)
  sdk.current = fake.sdk
  const spawner = fakeSpawner(behavior)
  class RecordingSubprocess extends SubprocessRuntime {
    override resolveExecutable(command: string): Promise<string> {
      return Promise.resolve(command)
    }

    override terminalEnvironment(): Promise<never> {
      return Promise.reject(new Error('unused'))
    }

    override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      return spawner.spawn(spec)
    }

    override spawnTerminal(): Promise<never> {
      return Promise.reject(new Error('unused'))
    }
  }
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(RecordingSubprocess)
  if (withAccounts) await ctx.plugin(AgentAccounts, { statusTimeoutMs: 1 })
  const fiber = ctx.plugin(Plugin, Plugin.Config({ displayName: 'Claude (Max)' }))
  await fiber
  return { ctx, fiber, queries: fake.queries, children: spawner.children }
}

describe('Claude Code plugin', () => {
  it('declares its entry exports and registers the route only while mounted', async () => {
    expect(Object.keys(Plugin).sort()).toEqual(['Config', 'apply', 'inject', 'name'])
    expect(Plugin.name).toBe('llm-claude-code')
    expect(Plugin.inject).toEqual(['llm', 'subprocess'])
    const { ctx, fiber } = await mounted([{}])
    expect(ctx.llm.listProviders()).toEqual([{ id: PROVIDER, name: 'Claude (Max)' }])
    await fiber.dispose()
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('answers a request sent through LlmRuntime with a managed, isolated CLI process in its own empty directory', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-parent')
    const { ctx, fiber, queries, children } = await mounted([{}, { messages: textReply('ok') }])
    const chunks: StreamChunk[] = await collect(ctx.llm.stream({
      provider: PROVIDER, model: 'haiku', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    }))
    vi.unstubAllEnvs()
    expect(chunks.filter(chunk => chunk.type === 'text-delta')).toEqual([{ type: 'text-delta', index: 0, text: 'ok' }])
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(queries).toHaveLength(2)
    const turn = children[1] as FakeChild
    expect(turn.terminated).toBe(1)
    expect(turn.spec.env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', DISABLE_AUTO_COMPACT: '1' })
    expect(turn.spec.env?.['ANTHROPIC_API_KEY']).toBeUndefined()
    expect(turn.spec.graceMs).toBe(2000)
    const directory = turn.spec.cwd
    expect(directory).toContain('dsh-claude-code-')
    expect(children[0]?.spec.cwd).toBe(directory)
    expect(existsSync(directory)).toBe(true)
    await fiber.dispose()
    expect(existsSync(directory)).toBe(false)
  })

  it('hands the usage limits that a request reports to its registration in ctx.agentAccounts', async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3_600
    const info = { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.8, resetsAt }
    const { ctx } = await mounted([{}, { messages: [message({ type: 'rate_limit_event', rate_limit_info: info }), ...textReply('ok')] }], {}, true)
    vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const before = Date.now()
    await collect(ctx.llm.stream({ provider: PROVIDER, model: 'haiku', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const quota = (await ctx.agentAccounts.list()).accounts[0]?.quota
    expect(quota).toMatchObject({
      source: 'requests',
      report: { state: 'reported', windows: [{ window: 'five-hour', state: 'warning', used: 0.8, resetsAt: resetsAt * 1000 }] },
    })
    const reported = quota?.report.state === 'reported' ? quota.report.windows[0]?.observedAt : undefined
    expect(reported).toBeGreaterThanOrEqual(before)
  })

  it('runs the next request in a new directory after a cleaner deleted the first one', async () => {
    const { ctx, fiber, children } = await mounted([{}, { messages: textReply('ok') }])
    await ctx.llm.listModels(PROVIDER)
    const first = (children[0] as FakeChild).spec.cwd
    rmSync(first, { recursive: true })
    await collect(ctx.llm.stream({ provider: PROVIDER, model: 'haiku', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }))
    const second = (children[1] as FakeChild).spec.cwd
    expect(second).not.toBe(first)
    expect(existsSync(second)).toBe(true)
    await fiber.dispose()
    expect(existsSync(second)).toBe(false)
  })

  it('waits on disposal until a running process has exited', async () => {
    const { ctx, fiber, children } = await mounted([{ silent: true }], { exitOnTerminate: false })
    const listing = ctx.llm.listModels(PROVIDER)
    const failed = expect(listing).rejects.toMatchObject({ code: 'ABORTED' })
    await vi.waitFor(() => { expect(children).toHaveLength(1) })
    let disposed = false
    const disposing = fiber.dispose().then(() => { disposed = true })
    await vi.waitFor(() => { expect(children[0]?.terminated).toBeGreaterThan(0) })
    expect(disposed).toBe(false)
    children[0]?.exit()
    await disposing
    await failed
    expect(disposed).toBe(true)
  })

  it('logs a process it could not observe after a request and still answers', async () => {
    const { ctx } = await mounted([{}], { waitError: new Error('lost') })
    const warned = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    expect(await ctx.llm.listModels(PROVIDER)).toHaveLength(2)
    expect(warned).toHaveBeenCalledWith('llm-claude-code: a Claude Code process could not be closed or observed: %o', new Error('lost'))
  })

  it('fails at load on configuration it cannot use', async () => {
    const { ctx } = await mounted([{}])
    expect(() => { Plugin.apply(ctx, { contextWindow: -1 }) }).toThrow('llm-claude-code: contextWindow must be a positive integer, got -1')
    expect(() => { Plugin.apply(ctx, { env: { ANTHROPIC_BASE_URL: 'https://proxy.example' } }) }).toThrow('env must not set ANTHROPIC_BASE_URL')
  })
})

describe('Claude Code plugin and ctx.agentAccounts', () => {
  /** The id that `SubscriptionsSection` in ui-settings-agent-accounts looks the route's sign-in up by. */
  const ACCOUNT = 'llm-claude-code'
  const SUBSCRIPTION = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', email: 'person@example.com' })

  /** A context whose status commands answer `reply`, with the account registry and the route over `config`. */
  async function accounts(config: Plugin.Config = {}) {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ScriptedSubprocess)
    const subprocess = ctx.get('subprocess') as ScriptedSubprocess
    subprocess.respond = (process) => { process.reply({ stdout: SUBSCRIPTION }) }
    await ctx.plugin(AgentAccounts, {})
    const fiber = ctx.plugin(Plugin, Plugin.Config(config))
    await fiber
    return { ctx, fiber, subprocess }
  }

  it('registers the CLI it runs under an id of its own until the plugin unloads', async () => {
    const { ctx, fiber, subprocess } = await accounts({ env: { CLAUDE_CONFIG_DIR: '/work' } })
    expect(await ctx.agentAccounts.list()).toEqual({
      accounts: [{
        id: ACCOUNT, product: 'Claude Code', loginCommand: 'claude auth login', configDirVariable: 'CLAUDE_CONFIG_DIR',
        customConfigDir: true, status: { state: 'signed-in', method: 'subscription', plan: 'max' },
        quota: { source: 'requests', report: { state: 'pending' } },
      }],
    })
    expect(subprocess.processes[0]!.spec.argv).toEqual([claudeCodeExecutable(import.meta.url), '--setting-sources=', 'auth', 'status', '--json'])
    expect(subprocess.processes[0]!.spec.env).toMatchObject({ CLAUDE_CONFIG_DIR: '/work' })
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
  })

  it('checks the sign-in in the environment of a request, without the backend the parent process selects', async () => {
    vi.stubEnv('CLAUDE_CODE_USE_BEDROCK', '1')
    vi.stubEnv('ANTHROPIC_PROFILE', 'work')
    const { ctx, subprocess } = await accounts({ env: { EXTRA: 'configured' } })
    // As the CLI answers with no sign-in of its own: the Bedrock variable alone reports a third-party sign-in.
    subprocess.respond = (process) => {
      const env: NodeJS.ProcessEnv = { ...scrubbedParentEnv(), ...process.spec.env }
      const bedrock = env['CLAUDE_CODE_USE_BEDROCK'] !== undefined
      process.reply({ stdout: JSON.stringify({ loggedIn: bedrock, authMethod: bedrock ? 'third_party' : 'none' }) })
    }
    expect((await ctx.agentAccounts.list()).accounts[0]!.status).toEqual({ state: 'signed-out' })
    const { env } = subprocess.processes[0]!.spec
    expect(env).toHaveProperty('CLAUDE_CODE_USE_BEDROCK', undefined)
    expect(env).toHaveProperty('ANTHROPIC_PROFILE', undefined)
    expect(env).toEqual(overlayEntries(childEnvironment({ EXTRA: 'configured' })))
  })

  it('checks the executable the route is configured to run', async () => {
    const { ctx, subprocess } = await accounts({ executable: '/opt/claude/bin/claude' })
    await ctx.agentAccounts.list()
    expect(subprocess.processes[0]!.spec.argv).toEqual(['/opt/claude/bin/claude', '--setting-sources=', 'auth', 'status', '--json'])
  })

  describe('beside a Claude Code subagent provider under its default name', () => {
    /** Answer as the CLI would for the sign-in each environment reaches. */
    function bySignIn(subprocess: ScriptedSubprocess): void {
      subprocess.respond = (process) => {
        const env = process.spec.env ?? {}
        if (env['ANTHROPIC_API_KEY'] !== undefined) process.reply({ stdout: JSON.stringify({ loggedIn: true, authMethod: 'api_key' }) })
        else if (env['CLAUDE_CONFIG_DIR'] === '/work') process.reply({ stdout: SUBSCRIPTION })
        else process.reply({ stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }) })
      }
    }

    /** The registry with the route and the account a subagent provider registers for `env`, in the given order. */
    async function both(env: Record<string, string>, first: 'route' | 'subagent') {
      vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
      onTestFinished(() => { vi.unstubAllEnvs() })
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(ScriptedSubprocess)
      bySignIn(ctx.get('subprocess') as ScriptedSubprocess)
      await ctx.plugin(AgentAccounts, {})
      const warned = vi.spyOn(ctx.logger, 'warn')
      const register = () => ctx.agentAccounts.register(new ClaudeCodeAccount(PROVIDER, () => env, 50, () => '/sdk/claude'))
      if (first === 'route') await ctx.plugin(Plugin, Plugin.Config({}))
      const subagent = register()
      if (first === 'subagent') await ctx.plugin(Plugin, Plugin.Config({}))
      const statuses = async () => Object.fromEntries((await ctx.agentAccounts.list()).accounts.map(entry => [entry.id, entry.status]))
      return { subagent, statuses, warned }
    }

    const SUBSCRIBED = { state: 'signed-in', method: 'subscription', plan: 'max' }

    it.each(['route', 'subagent'] as const)('shows each sign-in when the subagent has an API key and the %s registers first', async (first) => {
      const { subagent, statuses, warned } = await both({ ANTHROPIC_API_KEY: 'key' }, first)
      expect(await statuses()).toEqual({ [ACCOUNT]: { state: 'signed-out' }, [PROVIDER]: { state: 'signed-in', method: 'api-key' } })
      // The subagent's key works, so its failed run is not blamed on the route's missing sign-in.
      await expect(subagent.explainFailure(new Error('rate limit'), 'rate limit', new AbortController().signal)).resolves.toBeUndefined()
      expect(warned).not.toHaveBeenCalled()
    })

    it.each(['route', 'subagent'] as const)('shows each sign-in when the subagent moves its folder and the %s registers first', async (first) => {
      const { subagent, statuses, warned } = await both({ CLAUDE_CONFIG_DIR: '/work' }, first)
      expect(await statuses()).toEqual({ [ACCOUNT]: { state: 'signed-out' }, [PROVIDER]: SUBSCRIBED })
      subagent.dispose()
      expect(await statuses()).toEqual({ [ACCOUNT]: { state: 'signed-out' } })
      expect(warned).not.toHaveBeenCalled()
    })
  })

  it('surfaces a registration failure and keeps the route', async () => {
    class BrokenAccounts extends AgentAccounts {
      override register(): never {
        throw new Error('registry broken')
      }
    }
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ScriptedSubprocess)
    await ctx.plugin(BrokenAccounts, {})
    const logged: unknown[][] = []
    onTestFinished(ctx.logger.exporter({ levels: { default: 1 }, export: ({ args }) => { logged.push(args) } }))
    const warned = vi.spyOn(ctx.logger, 'warn')
    await ctx.plugin(Plugin, Plugin.Config({}))
    expect(ctx.llm.listProviders()).toEqual([{ id: PROVIDER, name: 'Claude Code (subscription)' }])
    await vi.waitFor(() => { expect(logged.flat()).toContainEqual(expect.objectContaining({ message: 'registry broken' })) })
    expect(warned).not.toHaveBeenCalled()
  })
})
