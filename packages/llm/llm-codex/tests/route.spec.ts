import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentAccounts from '@deepseek-ai/dsh-agent-accounts'
import { CODEX_LOGIN_COMMAND, CODEX_PRODUCT } from '@deepseek-ai/dsh-agent-accounts/codex'
import LlmRuntime, { type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { ACP_ROUTE_INSTRUCTIONS, CONVERSATION_FORMAT } from '@deepseek-ai/dsh-llm-agent-cli'
import SubprocessRuntime, { type SubprocessHandle, type SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { spawnSubprocess } from '@deepseek-ai/dsh-subprocess-local/src/spawn.ts'
import { CodexAccount } from '@deepseek-ai/dsh-subagent-codex/account'
import { codexAppServerArgv, codexArgv } from '@deepseek-ai/dsh-subagent-codex/run'
import * as codex from '../src/index.ts'
import { CODEX_ROUTE_INSTRUCTIONS } from '../src/instructions.ts'

/**
 * The Loader entry mounted with the LLM runtime and the scripted Codex of `mock-codex.ts`, started as a real process
 * in place of the package-local Codex wrapper: the sign-in check, the task text, the read-only layers, streaming,
 * failures, cancellation, the processes that unloading waits for, and the registration with `ctx.agentAccounts`. No
 * test starts Codex or contacts a model.
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'llm-codex-test-auxiliary': true
  }
}

const mockCodex = fileURLToPath(new URL('./mock-codex.ts', import.meta.url))

type SessionId = NonNullable<GenerateOptions['sessionId']>
type Frame = Record<string, unknown>

/** Stands for a Session; the route passes it from the Agent to the working-directory service unchanged. */
interface SessionStub {
  readonly id: string
}

/** What the fake services answer, and every process the route started. */
class World {
  readonly agents = new Map<string, { readonly session: SessionStub }>()
  readonly folders = new Map<SessionStub, string>()
  readonly hosts = new Map<SessionStub, { readonly id: string; readonly cwd: string }>()
  readonly spawned: SubprocessSpawnSpec[] = []
  readonly exited: boolean[] = []
  /** Resolves with the number of started processes each time one starts. */
  started = Promise.withResolvers<number>()
  /** Changes how a started process answers the route. */
  wrap: (child: SubprocessHandle, spec: SubprocessSpawnSpec) => SubprocessHandle = child => child
  /** Throws instead of starting a process. */
  refuse = false

  /** Open a Session whose folder is `folder`. */
  open(id: string, folder: string): SessionId {
    const session = { id }
    this.agents.set(id, { session })
    this.folders.set(session, folder)
    return id as SessionId
  }

  /** Wait until the route has started `count` processes. */
  async spawnedCount(count: number): Promise<void> {
    while (this.spawned.length < count) await this.started.promise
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

/** Starts `mock-codex.ts` with the arguments that the route gave the package-local Codex wrapper. */
class MockSubprocess extends SubprocessRuntime {
  constructor(ctx: Context, private readonly world: World) {
    super(ctx)
  }

  override resolveExecutable(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }

  override terminalEnvironment(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }

  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    const { world } = this
    world.spawned.push(spec)
    if (world.refuse) throw new Error('spawn refused at /private/path')
    const child = spawnSubprocess({ ...spec, argv: [process.execPath, mockCodex, ...spec.argv.slice(2)] })
    const index = world.exited.length
    world.exited.push(false)
    const exit = (): void => { world.exited[index] = true }
    void child.done.then(exit, exit)
    const started = world.started
    world.started = Promise.withResolvers<number>()
    started.resolve(world.spawned.length)
    return world.wrap(child, spec)
  }

  override spawnTerminal(): Promise<never> {
    return Promise.reject(new Error('unused'))
  }
}

function tempFolder(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => { rmSync(path, { recursive: true, force: true }) })
  return path
}

/**
 * Mount the route with the scripted Codex playing `scenario`; every frame it receives goes to `log`. `accounts` mounts
 * `ctx.agentAccounts` first, and a function also receives the root context before the route mounts.
 */
async function mounted(
  scenario = 'answer', config: Partial<codex.Config> = {}, login = 'chatgpt', accounts: boolean | ((root: Context) => void) = false,
) {
  const world = new World()
  const ctx = new Context()
  const log = join(tempFolder('llm-codex-log-'), 'frames.jsonl')
  onTestFinished(async () => {
    await ctx.fiber.dispose()
  })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MockSubprocess, world)
  await ctx.plugin(FakeAgents, world)
  await ctx.plugin(FakeWorkingDirectory, world)
  if (accounts !== false) await ctx.plugin(AgentAccounts, {})
  if (typeof accounts === 'function') accounts(ctx)
  const fiber = await ctx.plugin(codex, {
    disposeGraceMs: 200,
    ...config,
    env: { CODEX_MOCK_SCENARIO: scenario, CODEX_MOCK_LOGIN: login, CODEX_MOCK_LOG: log, ...config.env },
  })
  /** Every argv and frame the scripted Codex received, in order. */
  const frames = (): Frame[] => {
    if (!existsSync(log)) return []
    const lines = readFileSync(log, 'utf8').trim().split('\n')
    return lines.map((line): Frame => JSON.parse(line) as Frame)
  }
  return { ctx, fiber, world, frames }
}

function generate(sessionId: SessionId | undefined, extra: Partial<GenerateOptions> = {}): GenerateOptions {
  return {
    provider: 'codex-cli',
    model: 'default',
    ...sessionId === undefined ? {} : { sessionId },
    messages: [{ role: 'user', content: [{ type: 'text', text: 'What does this folder hold?' }] }],
    ...extra,
  }
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function texts(chunks: readonly StreamChunk[]): string[] {
  return chunks.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : [])
}

/** Run one request in a new Session folder and return its chunks. */
async function request(world: World, ctx: Context, extra: Partial<GenerateOptions> = {}) {
  const folder = tempFolder('llm-codex-session-')
  const chunks = await collect(ctx.llm.stream(generate(world.open('s1', folder), extra)))
  return { folder, chunks }
}

function failure(chunks: readonly StreamChunk[]): unknown {
  const last = chunks.at(-1)
  return last?.type === 'finish' ? last.reason : undefined
}

describe('the Loader entry', () => {
  it('declares its exports and needs the Session services', () => {
    expect(Object.keys(codex).sort()).toEqual(['Config', 'apply', 'inject', 'name'])
    expect(codex.name).toBe('llm-codex')
    expect(codex.inject).toEqual(['llm', 'subprocess', 'agents', 'workingDirectory'])
  })

  it('applies its defaults', () => {
    expect(codex.Config({})).toEqual({
      displayName: 'Codex (subscription)',
      models: [],
      env: {},
      contextWindow: 128_000,
      disposeGraceMs: 3_000,
      statusTimeoutMs: 15_000,
      maxOutputLength: 1_048_576,
    })
    expect(() => codex.Config({ models: [''] })).toThrow()
  })

  it('registers its route only while mounted, with every model read-only', async () => {
    const { ctx, fiber } = await mounted('answer', { models: ['gpt-5-codex'] })
    expect(ctx.llm.listProviders()).toEqual([{ id: 'codex-cli', name: 'Codex (subscription)' }])
    const models = await ctx.llm.listModels('codex-cli')
    expect(models.map(model => model.id)).toEqual(['default', 'gpt-5-codex'])
    for (const model of models) expect(model.badge).toMatchObject({ text: { en: 'Read-only' }, tone: 'warning' })
    await fiber.dispose()
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('ships its row switched off', () => {
    const patch = readFileSync(fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)), 'utf8')
    expect(patch).toContain("- id: llm-codex\n      name: '@deepseek-ai/dsh-llm-codex'\n      disabled: true\n")
  })
})

describe('a request', () => {
  it('checks the sign-in, then runs the package-local app-server read-only in the Session folder and streams the answer', async () => {
    const { ctx, world, frames } = await mounted('answer', { env: { CODEX_HOME: '/codex-home' } })
    const { folder, chunks } = await request(world, ctx)
    // Pieces that arrive while the reader is busy are joined, so only the whole text is fixed.
    expect(texts(chunks).join('')).toBe('Hello')
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })

    // Two processes, both through the package-local wrapper with fixed arguments, both in the Session folder.
    expect(world.spawned.map(spec => spec.argv)).toEqual([codexArgv(['login', 'status']), codexAppServerArgv()])
    expect(world.spawned.map(spec => spec.cwd)).toEqual([folder, folder])
    expect(world.spawned.map(spec => spec.env?.CODEX_HOME)).toEqual(['/codex-home', '/codex-home'])
    expect(world.spawned[0]!.stdio.stdin).toBe('ignore')
    expect(world.exited).toEqual([true, true])
    const argv = world.spawned.flatMap(spec => spec.argv).join(' ')
    for (const flag of ['danger', 'bypass', 'full-auto', '--sandbox', '--ask-for-approval', '-c', '--config']) {
      expect(argv).not.toContain(flag)
    }

    const received = frames()
    expect(received[0]).toEqual({ argv: ['login', 'status'] })
    expect(received[1]).toEqual({ argv: ['app-server', '--stdio'] })
    const threadStart = received.find(frame => frame.method === 'thread/start')
    expect(threadStart?.params).toEqual({ cwd: folder, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' })
    const turnStart = received.find(frame => frame.method === 'turn/start')
    expect(JSON.stringify(turnStart?.params)).toContain('What does this folder hold?')
    expect(readdirSync(folder)).toEqual([])
  })

  it('opens the task with the Codex instructions, which let Codex run commands that only read', async () => {
    const { ctx, world, frames } = await mounted('answer')
    await request(world, ctx)
    const turnStart = frames().find(frame => frame.method === 'turn/start')
    const { input } = turnStart?.params as { readonly input: readonly { readonly text: string }[] }
    expect(input).toHaveLength(1)
    expect(input[0]!.text.startsWith(`${CODEX_ROUTE_INSTRUCTIONS}\n\n${CONVERSATION_FORMAT}\n\n<dsh-message role="user">`)).toBe(true)
    expect(input[0]!.text).not.toContain(ACP_ROUTE_INSTRUCTIONS)
    expect(CODEX_ROUTE_INSTRUCTIONS).toContain('run shell commands that only read')
    expect(CODEX_ROUTE_INSTRUCTIONS).toContain('Your sandbox is read-only: it blocks every change to files and network access.')
    expect(CODEX_ROUTE_INSTRUCTIONS).toContain('If the task needs a change to files or access to the network, say so and stop.')
    expect(CODEX_ROUTE_INSTRUCTIONS).not.toContain('You cannot edit files, run commands')
  })

  it('passes a configured model to the thread', async () => {
    const { ctx, world, frames } = await mounted('answer', { models: ['gpt-5-codex'] })
    await request(world, ctx, { model: 'gpt-5-codex' })
    expect(frames().find(frame => frame.method === 'thread/start')?.params).toMatchObject({ model: 'gpt-5-codex' })
  })

  it('streams every message that is not commentary, a blank line apart, and completes a streamed message', async () => {
    const { ctx, world } = await mounted('messages')
    const { chunks } = await request(world, ctx)
    // A completed message that differs from its streamed text cannot take the streamed text back.
    expect(texts(chunks).join('')).toBe('First\n\nSecond\n\nThrid\n\nFourth')
    expect(chunks.find(chunk => chunk.type === 'block-end')).toMatchObject({ block: { text: 'First\n\nSecond\n\nThrid\n\nFourth' } })
  })

  it('without an open Session, on an execution host, or in a missing folder starts no process', async () => {
    const { ctx, world } = await mounted()
    const noWorkspace = (message: string) => ({ kind: 'error', failure: { code: 'AGENT_CLI_NO_WORKSPACE', message } })
    for (const sessionId of [undefined, 'closed' as SessionId]) {
      expect(failure(await collect(ctx.llm.stream(generate(sessionId)))))
        .toEqual(noWorkspace('Codex (subscription) answers only the conversation of an open Session, in that Session\'s folder.'))
    }
    const remote = world.open('remote', tempFolder('llm-codex-session-'))
    world.hosts.set(world.agents.get('remote')!.session, { id: 'host', cwd: '/remote' })
    expect(failure(await collect(ctx.llm.stream(generate(remote))))).toEqual(noWorkspace(
      'Codex (subscription) runs on this computer only, and this Session works on an execution host. Choose another model for this Session.',
    ))
    const gone = world.open('gone', join(tempFolder('llm-codex-session-'), 'missing'))
    expect(failure(await collect(ctx.llm.stream(generate(gone))))).toEqual(noWorkspace(
      'The folder of this Session is not available, so Codex (subscription) cannot run there.',
    ))
    expect(world.spawned).toEqual([])
  })

  it('for an auxiliary task starts no process', async () => {
    const { ctx, world } = await mounted()
    const { chunks } = await request(world, ctx, { purpose: 'llm-codex-test-auxiliary' })
    expect(failure(chunks)).toMatchObject({ kind: 'error', failure: { code: 'UNSUPPORTED_OPTION' } })
    expect(world.spawned).toEqual([])
  })
})

describe('the sign-in check', () => {
  const signIn = 'Run `codex login` in a terminal, sign in with ChatGPT, and send the message again.'

  it.each([
    ['signed-out', 'MISSING_CREDENTIAL', `Codex is not signed in on this computer. ${signIn}`],
    ['api-key', 'MISSING_CREDENTIAL', `Codex is signed in with an API key, and this route runs only on your ChatGPT plan. ${signIn}`],
    ['other', 'MISSING_CREDENTIAL', `Codex did not report a ChatGPT sign-in, and this route runs only on your ChatGPT plan. ${signIn}`],
    ['garbled', 'AGENT_CLI_FAILED', 'dsh could not read the sign-in status of Codex from `codex login status`.'],
    ['huge', 'AGENT_CLI_FAILED', 'dsh could not read the sign-in status of Codex from `codex login status`.'],
  ])('with a %s status fails the request before the app-server starts', async (login, code, message) => {
    const { ctx, world } = await mounted('answer', {}, login)
    const { chunks } = await request(world, ctx)
    expect(failure(chunks)).toEqual({ kind: 'error', failure: { code, message } })
    expect(world.spawned).toHaveLength(1)
    expect(world.exited).toEqual([true])
  })

  it('that does not finish in time ends the command', async () => {
    const { ctx, world } = await mounted('answer', { statusTimeoutMs: 300 }, 'hang')
    const { chunks } = await request(world, ctx)
    expect(failure(chunks)).toEqual({
      kind: 'error',
      failure: {
        code: 'AGENT_CLI_FAILED',
        message: '`codex login status` did not report the sign-in of Codex within 300 ms. Send the message again, or raise '
          + '`statusTimeoutMs` in the settings of this model route.',
      },
    })
    expect(world.exited).toEqual([true])
  })

  it('fails with fixed text when the command cannot start, run, or be confirmed closed', async () => {
    const refused = await mounted()
    refused.world.refuse = true
    expect(failure((await request(refused.world, refused.ctx)).chunks)).toEqual({
      kind: 'error',
      failure: { code: 'AGENT_CLI_FAILED', message: 'dsh could not start `codex login status` to check the sign-in of Codex.' },
    })

    const broken = await mounted()
    broken.world.wrap = child => ({ ...child, done: Promise.reject(new Error('lost at /private/path')) })
    expect(failure((await request(broken.world, broken.ctx)).chunks)).toEqual({
      kind: 'error',
      failure: { code: 'AGENT_CLI_FAILED', message: 'dsh could not run `codex login status` to check the sign-in of Codex.' },
    })

    const unconfirmed = await mounted()
    unconfirmed.world.wrap = child => ({ ...child, waitForExit: () => Promise.reject(new Error('lost at /private/path')) })
    expect(failure((await request(unconfirmed.world, unconfirmed.ctx)).chunks)).toEqual({
      kind: 'error',
      failure: { code: 'AGENT_CLI_FAILED', message: 'dsh could not confirm that `codex login status` exited.' },
    })
  })
})

describe('the read-only mode', () => {
  it.each(['unconfirmed-sandbox', 'network', 'approval-policy'])(
    'ends the run before the task reaches Codex when thread/start reports %s',
    async (scenario) => {
      const { ctx, world, frames } = await mounted(scenario)
      const { chunks } = await request(world, ctx)
      expect(failure(chunks)).toEqual({
        kind: 'error',
        failure: {
          code: 'AGENT_CLI_READ_ONLY_VIOLATION',
          message: 'Codex did not confirm its read-only sandbox and approval policy, so dsh ended it before sending the request.',
        },
      })
      expect(frames().some(frame => frame.method === 'turn/start')).toBe(false)
      expect(world.exited).toEqual([true, true])
    },
  )

  it.each([
    ['file-approval', { decision: 'decline' }],
    ['command-approval', { decision: 'cancel' }],
    ['permissions-approval', { permissions: {}, scope: 'turn' }],
  ])('refuses a %s request, ends the run, and leaves the folder unchanged', async (scenario, answer) => {
    const { ctx, world, frames } = await mounted(scenario)
    const { folder, chunks } = await request(world, ctx)
    expect(failure(chunks)).toEqual({
      kind: 'error',
      failure: {
        code: 'AGENT_CLI_READ_ONLY_VIOLATION',
        message: 'Codex asked for approval to run a command or change files. dsh refused it before it ran and ended the run.',
      },
    })
    expect(frames().find(frame => frame.id === 'approval-1' && frame.method === undefined)?.result).toEqual(answer)
    expect(texts(chunks)).toEqual([])
    expect(readdirSync(folder)).toEqual([])
    expect(world.exited).toEqual([true, true])
  })

  it.each([
    ['fileChange', 'a file change'],
    ['mcpToolCall', 'an MCP tool call'],
    ['dynamicToolCall', 'a dynamic tool call'],
    ['collabAgentToolCall', 'a subagent'],
    ['webSearch', 'a web search'],
    ['imageGeneration', 'an image generation'],
  ])('ends the run when Codex starts a %s item, and drops the text that follows', async (type, step) => {
    const { ctx, world } = await mounted(`item:${type}`)
    const { chunks } = await request(world, ctx)
    expect(failure(chunks)).toEqual({
      kind: 'error',
      failure: {
        code: 'AGENT_CLI_READ_ONLY_VIOLATION',
        message: `Codex started ${step}, which this read-only route does not allow, so dsh ended the run. Check the folder `
          + 'for changes: the step may already have run.',
      },
    })
    expect(texts(chunks)).toEqual([])
    expect(world.exited).toEqual([true, true])
  })
})

/**
 * The control for the refusals above: the same scripted turns, answered by a client that grants the approval, write
 * `approved.txt`. An unchanged folder after a refusal therefore shows the refusal, not a scenario that never writes.
 */
describe('the control client that grants approvals', () => {
  async function grant(scenario: string): Promise<string[]> {
    const folder = tempFolder('llm-codex-control-')
    const child = spawn(process.execPath, [mockCodex, 'app-server', '--stdio'], {
      cwd: folder,
      env: { ...process.env, CODEX_MOCK_SCENARIO: scenario },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    const exited = new Promise<void>((resolve) => { child.on('exit', () => { resolve() }) })
    const send = (frame: Frame): void => { child.stdin.write(`${JSON.stringify(frame)}\n`) }
    const completed = Promise.withResolvers<undefined>()
    createInterface({ input: child.stdout }).on('line', (line) => {
      const frame = JSON.parse(line) as Frame
      if (typeof frame.method === 'string' && frame.method.endsWith('/requestApproval')) {
        send({ id: frame.id, result: { decision: 'accept' } })
      }
      if (frame.method === 'turn/completed') completed.resolve(undefined)
    })
    send({ id: 1, method: 'initialize', params: {} })
    send({ id: 2, method: 'thread/start', params: { cwd: folder } })
    send({ id: 3, method: 'turn/start', params: {} })
    await completed.promise
    child.stdin.end()
    await exited
    return readdirSync(folder)
  }

  it.each(['file-approval', 'command-approval'])('lets the %s scenario write into the folder', async (scenario) => {
    expect(await grant(scenario)).toEqual(['approved.txt'])
  })
})

describe('a failed run', () => {
  it.each([
    ['usage-limit', 'QUOTA', 'Codex reached a usage limit of your ChatGPT plan. Wait until it resets, or choose another model.'],
    ['context-window', 'CONTEXT_WINDOW_EXCEEDED',
      'The conversation does not fit in the context window of the Codex model. Start a new Session, or choose another model for this one.'],
    ['disconnected', 'AGENT_CLI_FAILED', 'Codex failed (stage: turn; category: transport; HTTP status: 502)'],
    ['crash', 'AGENT_CLI_FAILED', 'Codex failed (stage: process; category: process; exit code: 3)'],
    // The exit code is known only when the process exit arrives before the closed output.
    ['exit-at-initialize', 'AGENT_CLI_FAILED',
      expect.stringMatching(/^Codex could not be started \(stage: initialize; category: unknown(?:; exit code: 2)?\)$/u)],
  ])('%s fails the request with fixed facts', async (scenario, code, message: unknown) => {
    const { ctx, world } = await mounted(scenario)
    const { chunks } = await request(world, ctx)
    expect(failure(chunks)).toEqual({ kind: 'error', failure: { code, message } })
    expect(world.exited).toEqual([true, true])
  })

  it('ends a run whose answer passes the limit', async () => {
    const { ctx, world } = await mounted('flood', { maxOutputLength: 12 })
    const { chunks } = await request(world, ctx)
    expect(texts(chunks)).toEqual(['0123456789'])
    expect(failure(chunks)).toEqual({
      kind: 'error',
      failure: {
        code: 'AGENT_CLI_OUTPUT_LIMIT',
        message: 'Codex wrote more than this route accepts, so dsh ended the run. Raise `maxOutputLength` in the settings of '
          + 'this model route if the answer is expected to be that long.',
      },
    })
    expect(world.exited).toEqual([true, true])
  })
})

describe('a process that could not be closed', () => {
  function leakAppServer(world: World): void {
    const lost = (signal: AbortSignal | undefined, child: SubprocessHandle) => signal === undefined
      ? Promise.reject(new Error('lost at /private/path'))
      : child.waitForExit(signal)
    world.wrap = (child, spec) => spec.argv.includes('app-server')
      ? { ...child, waitForExit: (signal?: AbortSignal) => lost(signal, child) }
      : child
  }

  it('reaches the log with fixed facts, and the answer stands', async () => {
    const { ctx, world } = await mounted()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    leakAppServer(world)
    const { chunks } = await request(world, ctx)
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^llm-codex: a Codex process could not be closed: /u))
    expect(JSON.stringify(warn.mock.calls)).not.toContain('/private/path')
  })

  it('after a failed start reaches the log, and the start failure stands', async () => {
    const { ctx, world } = await mounted('exit-at-initialize')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    leakAppServer(world)
    const { chunks } = await request(world, ctx)
    expect(failure(chunks)).toMatchObject({ kind: 'error', failure: { code: 'AGENT_CLI_FAILED' } })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^llm-codex: a Codex process that failed to start could not be closed: /u))
    expect(JSON.stringify(warn.mock.calls)).not.toContain('/private/path')
  })
})

describe('cancellation', () => {
  async function untilText(stream: AsyncIterator<StreamChunk>): Promise<void> {
    let chunk = await stream.next()
    while (chunk.done !== true && chunk.value.type !== 'text-delta') chunk = await stream.next()
  }

  async function rest(stream: AsyncIterator<StreamChunk>): Promise<StreamChunk[]> {
    const chunks: StreamChunk[] = []
    for (let next = await stream.next(); next.done !== true; next = await stream.next()) chunks.push(next.value)
    return chunks
  }

  const aborted = { kind: 'aborted', failure: { code: 'ABORTED', message: 'The Codex request was cancelled' } }

  it('by the request signal ends the app-server', async () => {
    const { ctx, world } = await mounted('hang')
    const controller = new AbortController()
    const stream = ctx.llm.stream(generate(world.open('s1', tempFolder('llm-codex-session-')), { signal: controller.signal }))[
      Symbol.asyncIterator
    ]()
    await untilText(stream)
    controller.abort()
    expect((await rest(stream)).at(-1)).toEqual({ type: 'finish', reason: aborted })
    expect(world.exited).toEqual([true, true])
  })

  it('by a reader that stops early ends the app-server', async () => {
    const { ctx, world } = await mounted('hang')
    const stream = ctx.llm.stream(generate(world.open('s1', tempFolder('llm-codex-session-'))))[Symbol.asyncIterator]()
    await untilText(stream)
    await stream.return?.()
    expect(world.exited).toEqual([true, true])
  })

  it.each([
    ['during the sign-in check', 'answer', 'hang', 1],
    ['during the app-server handshake', 'hang-initialize', 'chatgpt', 2],
    ['while Codex answers', 'hang', 'chatgpt', 2],
  ] as const)('by unloading %s waits until every process has exited', async (_when, scenario, login, count) => {
    const { ctx, fiber, world } = await mounted(scenario, {}, login)
    const stream = ctx.llm.stream(generate(world.open('s1', tempFolder('llm-codex-session-'))))[Symbol.asyncIterator]()
    const first = stream.next()
    await world.spawnedCount(count)
    if (scenario === 'hang') await first
    await fiber.dispose()
    expect(world.exited).toEqual(Array.from({ length: count }, () => true))
    const chunks = scenario === 'hang' ? await rest(stream) : [(await first).value as StreamChunk, ...await rest(stream)]
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: aborted })
  })
})

describe('the registration with ctx.agentAccounts', () => {
  it('lasts while the row is mounted, under llm-codex, and checks the Codex that a request runs', async () => {
    const { ctx, fiber, world } = await mounted('answer', { env: { CODEX_HOME: '/codex-home' }, disposeGraceMs: 40 }, 'chatgpt', true)
    expect(await ctx.agentAccounts.list()).toEqual({
      accounts: [{
        id: 'llm-codex', product: CODEX_PRODUCT, loginCommand: CODEX_LOGIN_COMMAND, configDirVariable: 'CODEX_HOME',
        customConfigDir: true, status: { state: 'signed-in', method: 'subscription' },
      }],
    })
    expect(world.spawned.map(spec => spec.argv)).toEqual([codexArgv(['login', 'status'])])
    expect(world.spawned[0]).toMatchObject({ graceMs: 40, env: { CODEX_HOME: '/codex-home' } })
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
  })

  it('reports a sign-in with an API key, which the route refuses', async () => {
    const { ctx } = await mounted('answer', {}, 'api-key', true)
    expect((await ctx.agentAccounts.list()).accounts[0]?.status).toEqual({ state: 'signed-in', method: 'api-key' })
  })

  it('keeps answering when a subagent provider holds llm-codex, which Settings then shows, and says so in the log', async () => {
    let warn: MockInstance | undefined
    const { ctx, world } = await mounted('answer', {}, 'chatgpt', (root) => {
      root.agentAccounts.register(new CodexAccount('llm-codex', { CODEX_MOCK_LOGIN: 'api-key' }, 40))
      warn = vi.spyOn(root.logger, 'warn')
    })
    expect(warn).toHaveBeenCalledWith(
      'llm-codex: Settings shows another registration under the id "llm-codex" instead of this route\'s CLI; '
      + 'give the subagent provider of that name another providerName',
    )
    expect((await ctx.agentAccounts.list()).accounts).toMatchObject([{ id: 'llm-codex', status: { method: 'api-key' } }])
    const { chunks } = await request(world, ctx)
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })
})
