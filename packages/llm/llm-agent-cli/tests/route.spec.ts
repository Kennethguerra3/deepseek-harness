import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentAccounts from '@deepseek-ai/dsh-agent-accounts'
import LlmRuntime, { type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SubprocessRuntime, { type SubprocessHandle, type SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { spawnSubprocess } from '@deepseek-ai/dsh-subprocess-local/src/spawn.ts'
import { ACP_AGENT_NAMES, ACP_AGENTS, type AcpAgentName } from '@deepseek-ai/dsh-subagent-acp-agents/catalog'
import * as copilot from '../src/copilot.ts'
import * as droid from '../src/droid.ts'
import * as grok from '../src/grok.ts'
import * as opencode from '../src/opencode.ts'
import { PROVIDERS, routePlugin, type AgentCliRouteConfig } from '../src/route.ts'

/**
 * Each Loader entry mounted with the LLM runtime: the route it registers, the Session folder a request runs in, the
 * configurations it refuses, the processes its unloading ends, and its CLI's registration with `ctx.agentAccounts`.
 * The CLI is the scripted mock ACP agent; its `--version` is a process that exits at once.
 */

const mockServer = fileURLToPath(new URL('../../../subagent/subagent-acp/tests/mock-acp-server.ts', import.meta.url))

const entries = { copilot, grok, droid, opencode }

type SessionId = NonNullable<GenerateOptions['sessionId']>

/** Stands for a Session; the route passes it from the Agent to the working-directory service unchanged. */
interface SessionStub {
  readonly id: string
}

/** What the fake services answer, shared with the test that mounted them. */
class World {
  readonly agents = new Map<string, { readonly session: SessionStub }>()
  readonly folders = new Map<SessionStub, string>()
  readonly hosts = new Map<SessionStub, { readonly id: string; readonly cwd: string }>()
  readonly spawned: SubprocessSpawnSpec[] = []
  readonly children: SubprocessHandle[] = []
  /** Changes how each started process answers dsh. */
  wrap: (child: SubprocessHandle) => SubprocessHandle = child => child

  /** Open a Session whose folder is `folder`. */
  open(id: string, folder: string): SessionId {
    const session = { id }
    this.agents.set(id, { session })
    this.folders.set(session, folder)
    return id as SessionId
  }
}

class FakeAgents extends Service {
  constructor(ctx: Context, private readonly world: World) {
    super(ctx, 'agents')
  }

  get(id: string): { readonly session: SessionStub } | undefined {
    return this.world.agents.get(id)
  }
}

class FakeWorkingDirectory extends Service {
  constructor(ctx: Context, private readonly world: World) {
    super(ctx, 'workingDirectory')
  }

  get(session: SessionStub): string | undefined {
    return this.world.folders.get(session)
  }

  host(session: SessionStub): { readonly id: string; readonly cwd: string } | undefined {
    return this.world.hosts.get(session)
  }
}

/** Starts the mock ACP agent for every CLI, as if it were installed at `/bin/<name>.exe`. */
class MockSubprocess extends SubprocessRuntime {
  constructor(ctx: Context, private readonly world: World) {
    super(ctx)
  }

  override resolveExecutable(command: string): Promise<string> {
    return Promise.resolve(`/bin/${command}.exe`)
  }

  override terminalEnvironment(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }

  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.world.spawned.push(spec)
    const version = spec.argv.at(-1) === '--version'
    const child = spawnSubprocess({ ...spec, argv: version ? [process.execPath, '-e', ''] : [process.execPath, mockServer] })
    this.world.children.push(child)
    return this.world.wrap(child)
  }

  override spawnTerminal(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }
}

async function mounted(agent: AcpAgentName = 'copilot', config: Partial<AgentCliRouteConfig> = {}, accounts = false) {
  const world = new World()
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await Promise.allSettled(world.children.map(child => child.done))
  })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MockSubprocess, world)
  await ctx.plugin(FakeAgents, world)
  await ctx.plugin(FakeWorkingDirectory, world)
  if (accounts) await ctx.plugin(AgentAccounts, {})
  const fiber = await ctx.plugin(entries[agent], config)
  return { ctx, fiber, world }
}

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'llm-agent-cli-route-'))
  onTestFinished(() => { rmSync(path, { recursive: true, force: true }) })
  return path
}

function generate(provider: string, sessionId: SessionId | undefined, model = 'default'): GenerateOptions {
  return {
    provider,
    model,
    ...sessionId === undefined ? {} : { sessionId },
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  }
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

/** The finish that ends a request the route refused, with the failure the runtime carries to the Session. */
async function refusal(stream: AsyncIterable<StreamChunk>, message: string): Promise<void> {
  await expect(collect(stream)).resolves.toEqual([
    { type: 'finish', reason: { kind: 'error', failure: { code: 'AGENT_CLI_NO_WORKSPACE', message } } },
  ])
}

describe('a Loader entry', () => {
  it.each(ACP_AGENT_NAMES)('of %s declares its exports and needs the Session services', (agent) => {
    const entry = entries[agent]
    expect(Object.keys(entry).sort()).toEqual(['Config', 'apply', 'inject', 'name'])
    expect(entry.name).toBe(`llm-agent-cli-${agent}`)
    expect(routePlugin(agent)).toBe(entry.name)
    expect(entry.inject).toEqual(['llm', 'subprocess', 'agents', 'workingDirectory'])
  })

  it('names each CLI as a subscription unless configured otherwise', () => {
    expect(ACP_AGENT_NAMES.map(agent => entries[agent].Config({}).displayName)).toEqual([
      'GitHub Copilot (subscription)', 'Grok (subscription)', 'Factory Droid (subscription)', 'OpenCode (subscription)',
    ])
    expect(copilot.Config({ displayName: 'Copilot (work)' }).displayName).toBe('Copilot (work)')
  })

  it('accepts model ids that cannot be read as options, and none for Factory Droid', () => {
    expect(copilot.Config({}).models).toEqual([])
    expect(opencode.Config({ models: ['anthropic/claude-4.5:x_1'] }).models).toEqual(['anthropic/claude-4.5:x_1'])
    expect(() => grok.Config({ models: ['--yolo'] })).toThrow()
    expect(() => droid.Config({ models: ['auto'] })).toThrow()
    expect(droid.Config({}).models).toBeUndefined()
  })

  it('registers its route only while mounted', async () => {
    const { ctx, fiber } = await mounted('grok', { models: ['grok-code'] })
    expect(ctx.llm.listProviders()).toEqual([{ id: 'grok-cli', name: 'Grok (subscription)' }])
    expect((await ctx.llm.listModels('grok-cli')).map(model => model.id)).toEqual(['default', 'grok-code'])
    await fiber.dispose()
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('offers only the CLI\'s own model for Factory Droid', async () => {
    const { ctx } = await mounted('droid')
    expect((await ctx.llm.listModels(PROVIDERS.droid)).map(model => model.id)).toEqual(['default'])
  })

  it.each(ACP_AGENT_NAMES.flatMap(agent => Object.keys(ACP_AGENTS[agent].launch(undefined).env).map(key => [agent, key] as const)))(
    'of %s refuses an env entry for %s, which keeps it read-only',
    async (agent, key) => {
      const { ctx } = await mounted('copilot')
      await expect(ctx.plugin(entries[agent], { env: { [key]: '0' } }))
        .rejects.toThrow(`llm-agent-cli: env must not set ${key}, which keeps ${ACP_AGENTS[agent].product} read-only`)
    },
  )

  it.each([
    ['copilot', 'copilot_allow_all', 'GitHub Copilot'],
    ['opencode', 'OPENCODE_CONFIG', 'OpenCode'],
  ] as const)('of %s refuses an env entry for %s, which widens what it may do', async (agent, key, product) => {
    const { ctx } = await mounted('droid')
    await expect(ctx.plugin(entries[agent], { env: { [key]: 'x' } }))
      .rejects.toThrow(`llm-agent-cli: env must not set ${key}, which can let ${product} do more than read`)
  })
})

describe('a request', () => {
  it('runs the CLI in its Session\'s folder with the configured name, model, and environment', async () => {
    const { ctx, world } = await mounted('copilot', {
      executable: 'copilot-next', models: ['gpt-x'], env: { MOCK_TEXT: 'answer' }, disposeGraceMs: 40,
    })
    const cwd = folder()
    const chunks = await collect(ctx.llm.stream(generate(PROVIDERS.copilot, world.open('s1', cwd), 'gpt-x')))
    expect(chunks.filter(chunk => chunk.type === 'text-delta')).toMatchObject([{ text: 'answer' }])
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(world.spawned).toHaveLength(1)
    expect(world.spawned[0]).toMatchObject({ cwd, graceMs: 40 })
    expect(world.spawned[0]!.argv).toEqual(['/bin/copilot-next.exe', ...ACP_AGENTS.copilot.launch('gpt-x').args])
    expect(world.spawned[0]!.env).toMatchObject({ MOCK_TEXT: 'answer', ...ACP_AGENTS.copilot.launch('gpt-x').env })
  })

  it('without an open Session starts no CLI', async () => {
    const { ctx, world } = await mounted()
    for (const sessionId of [undefined, 'closed' as SessionId]) {
      await refusal(
        ctx.llm.stream(generate(PROVIDERS.copilot, sessionId)),
        'GitHub Copilot (subscription) answers only the conversation of an open Session, in that Session\'s folder.',
      )
    }
    expect(world.spawned).toEqual([])
  })

  it('of a Session on an execution host starts no CLI', async () => {
    const { ctx, world } = await mounted()
    const sessionId = world.open('s1', folder())
    world.hosts.set(world.agents.get('s1')!.session, { id: 'host', cwd: '/remote' })
    await refusal(
      ctx.llm.stream(generate(PROVIDERS.copilot, sessionId)),
      'GitHub Copilot (subscription) runs on this computer only, and this Session works on an execution host. '
      + 'Choose another model for this Session.',
    )
    expect(world.spawned).toEqual([])
  })

  it('of a Session whose folder is gone starts no CLI', async () => {
    const { ctx, world } = await mounted()
    await refusal(
      ctx.llm.stream(generate(PROVIDERS.copilot, world.open('s1', join(folder(), 'missing')))),
      'The folder of this Session is not available, so GitHub Copilot (subscription) cannot run there.',
    )
    expect(world.spawned).toEqual([])
  })
})

describe('the CLI\'s registration with ctx.agentAccounts', () => {
  it('lasts while the row is mounted, under the plugin name, and checks the CLI that a request starts', async () => {
    const { ctx, fiber, world } = await mounted('opencode', {
      executable: 'opencode-next', env: { XDG_DATA_HOME: '/data' }, disposeGraceMs: 40,
    }, true)
    expect(await ctx.agentAccounts.list()).toEqual({
      accounts: [{
        id: 'llm-agent-cli-opencode', product: 'OpenCode', loginCommand: 'opencode auth login',
        configDirVariable: 'XDG_DATA_HOME', customConfigDir: true, status: { state: 'unverifiable' },
      }],
    })
    expect(world.spawned).toHaveLength(1)
    expect(world.spawned[0]).toMatchObject({ argv: ['/bin/opencode-next.exe', '--version'], graceMs: 40 })
    expect(world.spawned[0]!.env).toMatchObject({ XDG_DATA_HOME: '/data', ...ACP_AGENTS.opencode.launch(undefined).env })
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
  })

  it('says nothing about a configuration folder that the route does not set', async () => {
    const { ctx } = await mounted('grok', {}, true)
    const [entry] = (await ctx.agentAccounts.list()).accounts
    expect(entry).toMatchObject({ id: 'llm-agent-cli-grok', product: 'Grok Build', customConfigDir: false })
  })
})

describe('a process that could not be closed', () => {
  it('reaches the log with fixed facts, and the answer stands', async () => {
    const { ctx, world } = await mounted('copilot', { env: { MOCK_TEXT: 'answer' } })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    world.wrap = child => ({
      ...child,
      terminate: () => { child.terminate() },
      waitForExit: (signal?: AbortSignal) => signal === undefined ? Promise.reject(new Error('leaked /private/path')) : Promise.resolve(false),
    })
    const chunks = await collect(ctx.llm.stream(generate(PROVIDERS.copilot, world.open('s1', folder()))))
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^llm-agent-cli: a GitHub Copilot process could not be closed: /u))
    expect(JSON.stringify(warn.mock.calls)).not.toContain('/private/path')
  })
})

describe('unloading', () => {
  it('ends a running request and waits for its CLI to exit', async () => {
    const { ctx, fiber, world } = await mounted('copilot', { env: { MOCK_TEXT: 'partial', MOCK_HANG: '1' } })
    const stream = ctx.llm.stream(generate(PROVIDERS.copilot, world.open('s1', folder())))[Symbol.asyncIterator]()
    let chunk = await stream.next()
    while (chunk.done !== true && chunk.value.type !== 'text-delta') chunk = await stream.next()
    const exited = vi.fn()
    void world.children[0]!.done.then(exited)
    await fiber.dispose()
    expect(exited).toHaveBeenCalled()
    const rest: StreamChunk[] = []
    for (let next = await stream.next(); next.done !== true; next = await stream.next()) rest.push(next.value)
    expect(rest.at(-1)).toEqual({
      type: 'finish',
      reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'The GitHub Copilot request was cancelled' } },
    })
  })
})
