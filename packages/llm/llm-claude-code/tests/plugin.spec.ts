/** The mounted plugin serves a request through `LlmRuntime` and leaves no process or directory behind when disposed. */
import { existsSync, rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import SubprocessRuntime from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { PROVIDER } from '../src/adapter.ts'
import type { ClaudeCodeSdk } from '../src/query.ts'
import * as Plugin from '../src/index.ts'
import { collect, fakeSdk, fakeSpawner, textReply } from './fakes.ts'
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

/** A context with the LLM runtime, a recording subprocess service, and the plugin over a scripted SDK. */
async function mounted(scripts: Script[], behavior: SpawnerBehavior = {}) {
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
