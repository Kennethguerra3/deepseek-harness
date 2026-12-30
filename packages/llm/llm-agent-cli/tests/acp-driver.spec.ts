import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { PROTOCOL_VERSION, type SessionUpdate } from '@agentclientprotocol/sdk'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { streamAcpRun } from '@deepseek-ai/dsh-subagent-acp/run'
import { ACP_AGENTS, type AcpAgentLimits, type AcpAgentName } from '@deepseek-ai/dsh-subagent-acp-agents/catalog'
import {
  SubprocessExecutableNotFoundError, type SubprocessHandle, type SubprocessOutcome, type SubprocessSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import { spawnSubprocess } from '@deepseek-ai/dsh-subprocess-local/src/spawn.ts'
import { AcpAgentDriver } from '../src/acp-driver.ts'
import type { AgentCliEvent, AgentCliRequest } from '../src/driver.ts'

/**
 * The ACP driver against the scripted mock ACP agent in a real process: what reaches the CLI, how each failure reaches
 * the user, and that a CLI asking to edit or run something changes nothing.
 */

const mockServer = fileURLToPath(new URL('../../../subagent/subagent-acp/tests/mock-acp-server.ts', import.meta.url))

/** Options that would let a CLI do more than read; none may ever reach one. */
const PERMISSIVE_FLAGS = ['--dangerously-skip-permissions', '--allow-all-tools', '--allow-all', '--yolo', '--always-approve']

interface Setup {
  readonly agent?: AcpAgentName
  /** Configured environment entries; the mock agent reads its script from them. */
  readonly env?: Record<string, string>
  readonly limits?: Partial<AcpAgentLimits>
  readonly environment?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly executable?: string
  readonly resolve?: (command: string) => Promise<string>
  readonly wrap?: (child: SubprocessHandle) => SubprocessHandle
  readonly spawn?: (spec: SubprocessSpawnSpec) => SubprocessHandle
  readonly lifetime?: AbortSignal
  /** Both disposal graces; short for a child that ignores the cancellation, so its teardown fits the test timeout. */
  readonly graceMs?: number
}

const children: SubprocessHandle[] = []
afterEach(async () => { await Promise.allSettled(children.splice(0).map(child => child.done)) })

function driver(setup: Setup = {}) {
  const spawned: SubprocessSpawnSpec[] = []
  const warnings: string[] = []
  const subprocess = {
    resolveExecutable: vi.fn((command: string) => setup.resolve?.(command) ?? Promise.resolve(`/bin/${command}.exe`)),
    spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
      spawned.push(spec)
      if (setup.spawn !== undefined) return setup.spawn(spec)
      const child = spawnSubprocess({ ...spec, argv: [process.execPath, mockServer] })
      children.push(child)
      return setup.wrap?.(child) ?? child
    },
  }
  const instance = new AcpAgentDriver({
    agent: ACP_AGENTS[setup.agent ?? 'copilot'],
    executable: setup.executable,
    env: setup.env ?? {},
    limits: { maxMessageBytes: 1_048_576, maxOutputLength: 1_048_576, ...setup.limits },
    disposeEofGraceMs: setup.graceMs ?? 3_000,
    disposeGraceMs: setup.graceMs ?? 3_000,
    subprocess,
    lifetime: setup.lifetime ?? new AbortController().signal,
    warn: (message) => { warnings.push(message) },
    platform: setup.platform ?? process.platform,
    environment: setup.environment ?? {},
  })
  return { instance, spawned, warnings, subprocess }
}

function request(extra: Partial<AgentCliRequest> = {}): AgentCliRequest {
  return { prompt: 'p', cwd: process.cwd(), model: undefined, signal: new AbortController().signal, ...extra }
}

async function events(run: AsyncIterable<AgentCliEvent>): Promise<AgentCliEvent[]> {
  const all: AgentCliEvent[] = []
  for await (const event of run) all.push(event)
  return all
}

async function failure(run: AsyncIterable<AgentCliEvent>): Promise<LlmError> {
  const error = await events(run).then(() => undefined, (rejection: unknown) => rejection)
  expect(error).toBeInstanceOf(LlmError)
  return error as LlmError
}

function updates(...values: SessionUpdate[]): Record<string, string> {
  return { MOCK_UPDATES: JSON.stringify(values) }
}

/** A folder with one file, and its whole content, to show that a run changed nothing in it. */
function workspace(): { readonly folder: string; readonly snapshot: () => Record<string, string> } {
  const folder = mkdtempSync(join(tmpdir(), 'llm-agent-cli-'))
  onTestFinished(() => { rmSync(folder, { recursive: true, force: true }) })
  writeFileSync(join(folder, 'notes.txt'), 'original')
  const snapshot = (): Record<string, string> => Object.fromEntries(
    readdirSync(folder).map(name => [name, readFileSync(join(folder, name), 'utf8')]),
  )
  return { folder, snapshot }
}

describe('a run', () => {
  it('starts the catalog\'s read-only command line and streams the answer', async () => {
    const { instance, spawned } = driver({ env: { MOCK_TEXT: 'answer' } })
    await expect(events(instance.run(request()))).resolves.toEqual([
      { type: 'text', text: 'answer' },
      { type: 'finish', reason: 'stop' },
    ])
    const [spec] = spawned
    expect(spec?.argv).toEqual(['/bin/copilot.exe', ...ACP_AGENTS.copilot.launch(undefined).args])
    expect(spec?.argv.filter(arg => PERMISSIVE_FLAGS.some(flag => arg.startsWith(flag)))).toEqual([])
    expect(spec?.env).toMatchObject({ COPILOT_AUTO_UPDATE: 'false' })
    expect(spec?.cwd).toBe(process.cwd())
  })

  it('passes a model as the value of an option', async () => {
    const { instance, spawned } = driver({ env: { MOCK_TEXT: 'a' } })
    await events(instance.run(request({ model: 'gpt-5' })))
    expect(spawned[0]?.argv).toContain('--model=gpt-5')
  })

  it('starts Grok with the read-only profile this package ships', async () => {
    const { instance, spawned } = driver({ agent: 'grok', env: { MOCK_TEXT: 'a' } })
    await events(instance.run(request()))
    const argv = spawned[0]?.argv ?? []
    expect(argv).toContain('--no-leader')
    const profile = argv.find(arg => arg.startsWith('--agent-profile='))?.slice('--agent-profile='.length)
    expect(readFileSync(profile!, 'utf8')).toMatch(/^tools: Read, Grep$/mu)
  })

  it('reports an answer its own limit cut', async () => {
    const { instance } = driver({ env: { MOCK_TEXT: 'a', MOCK_STOP: 'max_tokens' } })
    await expect(events(instance.run(request()))).resolves.toEqual([
      { type: 'text', text: 'a' },
      { type: 'finish', reason: 'max-tokens' },
    ])
  })

  it('ends the process when the reader stops early', async () => {
    const { instance } = driver({ env: { MOCK_TEXT: 'first', MOCK_HANG: '1' } })
    for await (const event of instance.run(request())) {
      expect(event).toEqual({ type: 'text', text: 'first' })
      break
    }
    await instance.quiesce()
    await expect(children[0]!.done).resolves.toBeDefined()
  })

  it('reports a process it could not close without failing the answer', async () => {
    const raw = 'teardown leaked /private/path'
    const { instance, warnings } = driver({
      env: { MOCK_TEXT: 'answer' },
      wrap: child => ({
        ...child,
        terminate: () => { child.terminate() },
        waitForExit: (signal?: AbortSignal) => signal === undefined ? Promise.reject(new Error(raw)) : Promise.resolve(false),
      }),
    })
    await expect(events(instance.run(request()))).resolves.toEqual([
      { type: 'text', text: 'answer' },
      { type: 'finish', reason: 'stop' },
    ])
    const facts = 'subagent-acp: Subagent failure (provider: GitHub Copilot; stage: teardown; '
    expect(warnings).toEqual([expect.stringMatching(/^llm-agent-cli: a GitHub Copilot process could not be closed: /u)])
    expect(warnings[0]).toContain(`could not be closed: ${facts}`)
    expect(warnings.join('')).not.toContain(raw)
  })

  it('waits for no process when none runs', async () => {
    await expect(driver().instance.quiesce()).resolves.toBeUndefined()
  })
})

describe('a CLI that asks to do more than read', () => {
  it.each(['edit', 'execute'])('is refused a tool of kind %s, and the folder stays as it was', async (kind) => {
    const { folder, snapshot } = workspace()
    const before = snapshot()
    const { instance } = driver({
      env: { MOCK_PERMISSION: '1', MOCK_TOOL_KIND: kind, MOCK_PERMISSION_WRITE: join(folder, 'changed.txt') },
    })
    const error = await failure(instance.run(request({ cwd: folder })))
    expect(error.code).toBe('AGENT_CLI_FAILED')
    expect(error.message).toBe(
      'GitHub Copilot stopped before it finished its answer '
      + `(ACP unattended decision (policy: reject; request: ${kind}; decision: denied))`,
    )
    expect(snapshot()).toEqual(before)
    expect(existsSync(join(folder, 'changed.txt'))).toBe(false)
  })

  it('would have changed the folder if the request had been allowed', async () => {
    const { folder } = workspace()
    const target = join(folder, 'changed.txt')
    const run = await streamAcpRun({ prompt: [{ type: 'text', text: 'p' }], signal: new AbortController().signal }, {
      command: process.execPath,
      args: [mockServer],
      cwd: folder,
      permission: 'allow',
      env: { MOCK_PERMISSION: '1', MOCK_TOOL_KIND: 'edit', MOCK_PERMISSION_WRITE: target },
      disposeEofGraceMs: 3_000,
      disposeGraceMs: 3_000,
      spawn: spec => spawnSubprocess(spec),
    })
    await run.result
    await run.dispose()
    expect(readFileSync(target, 'utf8')).toBe('written by the child')
  })

  it.each(['edit', 'execute'])('is ended when it reports a tool of kind %s that ran', async (kind) => {
    const { folder, snapshot } = workspace()
    const before = snapshot()
    const { instance } = driver({
      env: {
        ...updates({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'x', kind: kind as 'edit', status: 'in_progress' }),
        MOCK_HANG: '1',
        MOCK_IGNORE_CANCEL: '1',
      },
      graceMs: 250,
    })
    const error = await failure(instance.run(request({ cwd: folder })))
    expect(error.code).toBe('AGENT_CLI_READ_ONLY_VIOLATION')
    expect(error.message).toBe(
      `GitHub Copilot reported a tool of kind ${kind}, which does more than read, so dsh ended the run. `
      + 'The tool may already have run: check the workspace for changes.',
    )
    expect(snapshot()).toEqual(before)
  })

  it('fails the request when the report comes after the answer', async () => {
    const line = (message: object): string => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const replies: Record<string, (id: unknown) => string> = {
      'initialize': id => line({ id, result: { protocolVersion: PROTOCOL_VERSION } }),
      'session/new': id => line({ id, result: { sessionId: 's' } }),
      'session/prompt': id => [
        line({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } } } }),
        line({ id, result: { stopReason: 'end_turn' } }),
      ].join(''),
    }
    const requests = createInterface({ input: stdin })
    requests.on('error', () => {})
    requests.on('line', (text) => {
      const { id, method } = JSON.parse(text) as { id: unknown; method: string }
      const reply = replies[method]
      if (reply !== undefined) stdout.write(reply(id))
    })
    const terminated = Promise.withResolvers<undefined>()
    const { instance } = driver({
      spawn: () => ({
        control: undefined, stdin, stdout, stderr: undefined, collected: {},
        terminate: () => { terminated.resolve(undefined) },
        done: Promise.withResolvers<SubprocessOutcome>().promise,
        // The CLI reports a command after its answer, while dsh waits for it to exit; the guard then ends it.
        waitForExit: (signal?: AbortSignal) => {
          if (signal !== undefined) {
            stdout.write(line({
              method: 'session/update',
              params: { sessionId: 's', update: { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', kind: 'execute', status: 'completed' } },
            }))
          }
          return terminated.promise.then(() => true)
        },
      }),
    })
    const received: AgentCliEvent[] = []
    const error = await (async () => {
      for await (const event of instance.run(request())) received.push(event)
    })().then(() => undefined, (rejection: unknown) => rejection)
    expect(received).toEqual([{ type: 'text', text: 'done' }])
    expect(error).toMatchObject({ code: 'AGENT_CLI_READ_ONLY_VIOLATION' })
  })

  it('is ended when it does not confirm its read-only mode', async () => {
    const { instance } = driver({ agent: 'opencode', env: { MOCK_TEXT: 'a' } })
    const error = await failure(instance.run(request()))
    expect(error.code).toBe('AGENT_CLI_READ_ONLY_VIOLATION')
    expect(error.message).toBe('OpenCode did not confirm its read-only mode, so dsh ended the run.')
  })

  it('answers once it confirms that mode', async () => {
    const mode = { id: 'mode', name: 'Mode', type: 'select', currentValue: 'dsh-read-only', options: [{ value: 'dsh-read-only', name: 'r' }] }
    const { instance } = driver({ agent: 'opencode', env: { MOCK_TEXT: 'a', MOCK_CONFIG_OPTIONS: JSON.stringify([mode]) } })
    await expect(events(instance.run(request()))).resolves.toEqual([{ type: 'text', text: 'a' }, { type: 'finish', reason: 'stop' }])
  })
})

describe('a request that cannot be served', () => {
  it.each(['session', 'prompt'])('names the sign-in command when the CLI asks at %s', async (stage) => {
    const { instance } = driver({ env: { MOCK_AUTH_REQUIRED: stage } })
    const error = await failure(instance.run(request()))
    expect(error.code).toBe('MISSING_CREDENTIAL')
    expect(error.message).toBe(
      'GitHub Copilot is not signed in on this computer. Run `copilot login` in a terminal, sign in with your own plan, '
      + 'and send the message again.',
    )
  })

  it('starts nothing when the CLI is not installed', async () => {
    const { instance, spawned } = driver({ resolve: command => Promise.reject(new SubprocessExecutableNotFoundError(command)) })
    const error = await failure(instance.run(request()))
    expect(error.code).toBe('AGENT_CLI_NOT_INSTALLED')
    expect(error.message).toBe(
      'GitHub Copilot is not installed where dsh looks for it. Install it, sign in with `copilot login` in a terminal, '
      + 'and send the message again.',
    )
    expect(spawned).toEqual([])
  })

  it('starts nothing when the configured executable cannot be started on Windows', async () => {
    const executable = 'C:\\tools\\copilot.cmd'
    const { instance, spawned } = driver({ platform: 'win32', executable, resolve: () => Promise.resolve(executable) })
    const error = await failure(instance.run(request()))
    expect(error.code).toBe('AGENT_CLI_NOT_INSTALLED')
    expect(error.message).toContain('neither an .exe nor a .com file')
    expect(spawned).toEqual([])
  })

  it('starts nothing when the lookup fails', async () => {
    const { instance } = driver({ resolve: () => Promise.reject(new Error('lookup broke')) })
    const error = await failure(instance.run(request()))
    expect(error.code).toBe('AGENT_CLI_FAILED')
    expect(error.message).toBe('GitHub Copilot could not be started')
  })

  it('starts nothing while dsh\'s environment would widen what the CLI may do', async () => {
    const { instance, subprocess } = driver({ environment: { copilot_allow_all: 'false' } })
    const error = await failure(instance.run(request()))
    expect(error.code).toBe('AGENT_CLI_UNSAFE_ENVIRONMENT')
    expect(error.message).toBe(
      'dsh\'s environment sets copilot_allow_all, which can let GitHub Copilot do more than read, so dsh did not start it. '
      + 'Remove the variable and restart dsh.',
    )
    expect(subprocess.resolveExecutable).not.toHaveBeenCalled()
  })

  it('fails a refused answer', async () => {
    const { instance } = driver({ env: { MOCK_TEXT: 'no', MOCK_STOP: 'refusal' } })
    await expect(failure(instance.run(request()))).resolves.toMatchObject({ code: 'CONTENT_REFUSED' })
  })

  it('fails a run the CLI stopped on its own', async () => {
    const { instance } = driver({ env: { MOCK_TEXT: 'a', MOCK_STOP: 'cancelled' } })
    await expect(failure(instance.run(request())))
      .resolves.toMatchObject({ code: 'AGENT_CLI_FAILED', message: 'GitHub Copilot stopped before it finished its answer' })
  })

  it('fails a run that hit the CLI\'s own turn limit', async () => {
    const { instance } = driver({ env: { MOCK_TEXT: 'a', MOCK_STOP: 'max_turn_requests' } })
    const error = await failure(instance.run(request()))
    expect(error.code).toBe('AGENT_CLI_FAILED')
    expect(error.message).toMatch(/^GitHub Copilot ended without an answer \(.*category: remote-limit/u)
  })

  it('fails a run whose process exited, with its exit code', async () => {
    const { instance } = driver({ env: { MOCK_TEXT: 'partial', MOCK_CRASH_AFTER_CHUNK: '1' } })
    const received: AgentCliEvent[] = []
    const error = await (async () => {
      for await (const event of instance.run(request())) received.push(event)
    })().then(() => undefined, (rejection: unknown) => rejection)
    expect(received).toEqual([{ type: 'text', text: 'partial' }])
    expect(error).toMatchObject({ code: 'AGENT_CLI_FAILED', message: 'GitHub Copilot failed (stage: process; category: process-exit; exit code: 17)' })
  })

  it('fails a run whose process did not start, without the text of the system error', async () => {
    const { instance } = driver({
      spawn: () => { throw Object.assign(new Error('spawn C:/Users/someone/copilot.exe EACCES'), { code: 'EACCES' }) },
    })
    await expect(failure(instance.run(request()))).resolves.toMatchObject({
      code: 'AGENT_CLI_FAILED', message: 'GitHub Copilot failed (stage: process; category: process-start)',
    })
  })

  it('fails a run that wrote more than the limit', async () => {
    const { instance } = driver({ env: { MOCK_REPEAT_TEXT: '4000', MOCK_HANG: '1' }, limits: { maxOutputLength: 100 } })
    await expect(failure(instance.run(request()))).resolves.toMatchObject({ code: 'AGENT_CLI_OUTPUT_LIMIT' })
  })
})

describe('cancellation', () => {
  it('starts nothing for a request already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const { instance, spawned } = driver()
    await expect(failure(instance.run(request({ signal: controller.signal })))).resolves.toMatchObject({ code: 'ABORTED' })
    expect(spawned).toEqual([])
  })

  it('ends a running request and its process', async () => {
    const controller = new AbortController()
    const { instance } = driver({ env: { MOCK_TEXT: 'first', MOCK_HANG: '1' } })
    const reader = instance.run(request({ signal: controller.signal }))[Symbol.asyncIterator]()
    await expect(reader.next()).resolves.toEqual({ value: { type: 'text', text: 'first' }, done: false })
    controller.abort()
    await expect(reader.next()).rejects.toMatchObject({ code: 'ABORTED' })
    await expect(children[0]!.done).resolves.toBeDefined()
  })

  it('waits, when the route unloads, for a CLI that has not answered its handshake yet', async () => {
    const lifetime = new AbortController()
    const spawned = Promise.withResolvers<undefined>()
    const exited = Promise.withResolvers<boolean>()
    const order: string[] = []
    // A CLI that never answers `initialize` and exits only once dsh closes its input.
    const stdin = new PassThrough()
    stdin.resume()
    stdin.on('finish', () => {
      order.push('exited')
      exited.resolve(true)
    })
    const { instance } = driver({
      lifetime: lifetime.signal,
      spawn: (): SubprocessHandle => {
        spawned.resolve(undefined)
        return {
          stdin,
          stdout: new PassThrough(),
          stderr: undefined,
          control: undefined,
          collected: {},
          done: Promise.withResolvers<SubprocessOutcome>().promise,
          terminate: () => { order.push('terminated') },
          waitForExit: () => exited.promise,
        }
      },
    })
    const settled = failure(instance.run(request()))
    await spawned.promise
    lifetime.abort()
    await instance.quiesce()
    order.push('quiesced')
    expect(order).toEqual(['exited', 'quiesced'])
    await expect(settled).resolves.toMatchObject({ code: 'ABORTED' })
  })

  it('ends every request when the route unloads, and waits for the processes', async () => {
    const lifetime = new AbortController()
    const { instance } = driver({ env: { MOCK_TEXT: 'first', MOCK_HANG: '1', MOCK_IGNORE_CANCEL: '1' }, lifetime: lifetime.signal })
    const reader = instance.run(request())[Symbol.asyncIterator]()
    await reader.next()
    lifetime.abort()
    const settled = reader.next()
    await instance.quiesce()
    await expect(settled).rejects.toMatchObject({ code: 'ABORTED' })
  })
})
