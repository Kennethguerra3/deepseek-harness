import { describe, expect, it, vi } from 'vitest'
import { LlmError, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AgentCliAdapter, DEFAULT_MODEL, type AgentCliRoute } from '../src/adapter.ts'
import { agentCliFailure, type AgentCliDriver, type AgentCliEvent, type AgentCliRequest } from '../src/driver.ts'

/** What the model route accepts, what it refuses before any CLI starts, and how a run becomes stream chunks. */

const PROVIDER = 'copilot-cli'

/** A driver that replays fixed events and records each request. */
class ScriptedDriver implements AgentCliDriver {
  readonly product = 'Example CLI'
  readonly requests: AgentCliRequest[] = []

  constructor(private readonly events: readonly AgentCliEvent[], private readonly failure?: Error) {}

  async* run(request: AgentCliRequest): AsyncGenerator<AgentCliEvent, void> {
    this.requests.push(request)
    for (const event of this.events) {
      await Promise.resolve()
      yield event
    }
    if (this.failure !== undefined) throw this.failure
  }
}

/** The task text of a request with one user message: the route's instructions, the conversation format, then the message. */
const TASK_TEXT = /^# Example route\n\n# Conversation format\n[\s\S]*<dsh-message role="user">\nhi\n<\/dsh-message>$/u

function adapter(driver: AgentCliDriver, route: Partial<AgentCliRoute> = {}): AgentCliAdapter {
  return new AgentCliAdapter({
    displayName: 'Example (subscription)',
    driver,
    models: ['gpt-x'],
    contextWindow: 64_000,
    folders: { folder: () => '/work' },
    instructions: '# Example route',
    ...route,
  })
}

function options(extra: Partial<GenerateOptions<string>> = {}): GenerateOptions<string> {
  return {
    provider: PROVIDER,
    model: DEFAULT_MODEL,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    ...extra,
  }
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

describe('the route catalog', () => {
  it('names the provider and retries nothing', () => {
    const route = adapter(new ScriptedDriver([]))
    expect(route.providerInfo(PROVIDER)).toEqual({ id: PROVIDER, name: 'Example (subscription)' })
    expect(route.providerRetryPolicy(PROVIDER)).toMatchObject({ mode: 'normal', maxRetries: 0 })
  })

  it('lists the CLI\'s own model and the configured ones, each marked read-only and without dsh\'s tools', async () => {
    const models = await adapter(new ScriptedDriver([])).listModels(PROVIDER)
    expect(models.map(model => [model.id, model.name])).toEqual([[DEFAULT_MODEL, 'Example CLI'], ['gpt-x', 'gpt-x']])
    expect(models.map(model => model.description)).toEqual([
      'Answers through the CLI, read-only. dsh\'s tools are not available with this model.',
      'Answers through the CLI, read-only. dsh\'s tools are not available with this model.',
    ])
    expect(models[0]).toMatchObject({
      provider: PROVIDER,
      inputModalities: ['text'],
      badge: { text: { en: 'Read-only', es: 'Solo lectura' }, tone: 'warning' },
    })
    expect(Object.keys(models[0]!.badge!.text)).toEqual(['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])
  })

  it('resolves a listed model with the configured context window', async () => {
    await expect(adapter(new ScriptedDriver([])).resolveModel(PROVIDER, 'gpt-x'))
      .resolves.toEqual({
        provider: PROVIDER,
        id: 'gpt-x',
        name: 'gpt-x',
        description: 'Answers through the CLI, read-only. dsh\'s tools are not available with this model.',
        inputModalities: ['text'],
        context: { contextWindow: 64_000 },
      })
  })

  it('refuses a model it does not list', async () => {
    await expect(adapter(new ScriptedDriver([])).resolveModel(PROVIDER, 'other'))
      .rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  })
})

describe('a request', () => {
  it('streams the answer as one text block, then the usage and the finish', async () => {
    const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 }
    const driver = new ScriptedDriver([
      { type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }, { type: 'usage', usage }, { type: 'finish', reason: 'stop' },
    ])
    await expect(collect(adapter(driver).stream(options()))).resolves.toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'Hel' },
      { type: 'text-delta', index: 0, text: 'lo' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'Hello' } },
      { type: 'usage', usage },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    expect(driver.requests).toEqual([{
      prompt: expect.stringMatching(TASK_TEXT) as string,
      cwd: '/work',
      model: undefined,
      signal: expect.any(AbortSignal) as AbortSignal,
    }])
  })

  it('passes a configured model and the request\'s signal, and reports a cut answer', async () => {
    const driver = new ScriptedDriver([{ type: 'text', text: 'partial' }, { type: 'finish', reason: 'max-tokens' }])
    const { signal } = new AbortController()
    const chunks = await collect(adapter(driver).stream(options({ model: 'gpt-x', signal, stop: [] })))
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'max-tokens' } })
    expect(driver.requests[0]).toMatchObject({ model: 'gpt-x', signal })
  })

  it('runs in the folder of the request\'s Session', async () => {
    const folder = vi.fn(() => '/session')
    const driver = new ScriptedDriver([{ type: 'text', text: 'a' }, { type: 'finish', reason: 'stop' }])
    await collect(adapter(driver, { folders: { folder } }).stream(options({ sessionId: 's1' as NonNullable<GenerateOptions['sessionId']> })))
    expect(folder).toHaveBeenCalledWith('s1')
    expect(driver.requests[0]?.cwd).toBe('/session')
  })

  it.each([
    ['an auxiliary request', { purpose: 'session-title' }, 'UNSUPPORTED_OPTION'],
    ['a temperature', { temperature: 0.2 }, 'UNSUPPORTED_OPTION'],
    ['stop sequences', { stop: ['END'] }, 'UNSUPPORTED_OPTION'],
    ['a reasoning effort', { reasoningEffort: 'high' }, 'UNSUPPORTED_REASONING_EFFORT'],
    ['a model it does not list', { model: 'other' }, 'UNKNOWN_MODEL'],
  ])('refuses %s before any CLI starts', async (_case, extra, code) => {
    const driver = new ScriptedDriver([{ type: 'finish', reason: 'stop' }])
    await expect(collect(adapter(driver).stream(options(extra as Partial<GenerateOptions<string>>)))).rejects.toMatchObject({ code })
    expect(driver.requests).toEqual([])
  })

  it('tells the user to choose another model for an auxiliary task', async () => {
    const failure = await collect(adapter(new ScriptedDriver([])).stream(options({ purpose: 'compaction' })))
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(LlmError)
    expect((failure as LlmError).message).toBe(
      'Example (subscription) answers only the conversation itself, so it does not serve "compaction" requests. '
      + 'Choose another model for this task in Settings.',
    )
  })

  it('starts nothing when the Session has no usable folder', async () => {
    const driver = new ScriptedDriver([{ type: 'finish', reason: 'stop' }])
    const folder = (): string => { throw agentCliFailure('no folder', 'AGENT_CLI_NO_WORKSPACE') }
    await expect(collect(adapter(driver, { folders: { folder } }).stream(options())))
      .rejects.toMatchObject({ code: 'AGENT_CLI_NO_WORKSPACE', message: 'no folder' })
    expect(driver.requests).toEqual([])
  })

  it('fails an answer without text', async () => {
    await expect(collect(adapter(new ScriptedDriver([{ type: 'finish', reason: 'stop' }])).stream(options())))
      .rejects.toMatchObject({ code: 'EMPTY_RESPONSE' })
  })

  it('fails a run that ended without a finish', async () => {
    await expect(collect(adapter(new ScriptedDriver([{ type: 'text', text: 'a' }])).stream(options())))
      .rejects.toMatchObject({ code: 'AGENT_CLI_FAILED' })
  })

  it('passes a failure of the driver on', async () => {
    const failure = agentCliFailure('denied', 'AGENT_CLI_READ_ONLY_VIOLATION', new Error('cause'))
    await expect(collect(adapter(new ScriptedDriver([{ type: 'text', text: 'a' }], failure)).stream(options())))
      .rejects.toBe(failure)
    expect(failure.cause).toEqual(new Error('cause'))
  })
})
