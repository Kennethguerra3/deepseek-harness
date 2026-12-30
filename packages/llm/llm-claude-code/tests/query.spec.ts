/** Each operation runs one isolated Claude Code query under a time limit and returns only after its process exited. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SUBSCRIPTION_REQUIRED_MESSAGE } from '../src/failure.ts'
import { CONVERSATION_FORMAT } from '../src/prompt.ts'
import { discover, orAborted, streamTurn } from '../src/query.ts'
import { declaredToolName } from '../src/tool-names.ts'
import { collect, DISCOVERY, fakeRuntime, message, promptOf, textReply } from './fakes.ts'

const request = (extra: Partial<GenerateOptions> = {}): GenerateOptions => ({
  provider: 'claude-code', model: 'default', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], ...extra,
})
const never = new AbortController().signal

afterEach(() => { vi.useRealTimers() })

describe('Claude Code turn options', () => {
  it('turns every Claude Code tool and setting source off, limits the query to one model response, and isolates the process', async () => {
    const { runtime, queries, children } = fakeRuntime([{ messages: textReply('ok') }])
    await collect(streamTurn(runtime, request(), false))
    const options = queries[0]?.options
    expect(options).toMatchObject({
      cwd: '/work', model: 'default', tools: [], settingSources: [], strictMcpConfig: true, plugins: [], skills: [],
      persistSession: false, includePartialMessages: true, maxTurns: 1, permissionMode: 'default',
    })
    expect(options?.env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', DISABLE_AUTO_COMPACT: '1' })
    for (const absent of ['pathToClaudeCodeExecutable', 'effort', 'thinking', 'mcpServers']) expect(options).not.toHaveProperty(absent)
    expect(await options?.canUseTool?.('mcp__dsh__read', {}, { signal: never, toolUseID: 't', requestId: 'r' })).toEqual({
      behavior: 'deny', message: 'The application runs tool calls after the reply ends.', interrupt: true,
    })
    expect(children[0]?.spec).toMatchObject({ argv: ['claude', '--print'], cwd: '/work', graceMs: 2000 })
  })

  it('passes the executable, effort, thinking display, output cap, and declared tools', async () => {
    const { runtime, queries } = fakeRuntime([{ messages: textReply('ok') }], { executable: 'C:/tools/claude.exe', thinkingDisplay: 'omitted' })
    const tools = [{ name: 'read', description: 'Read a file.', parameters: { type: 'object' } }]
    await collect(streamTurn(runtime, request({ reasoningEffort: ReasoningEffortId('xhigh'), maxTokens: 512, tools, stop: [] }), true))
    expect(queries[0]?.options).toMatchObject({
      pathToClaudeCodeExecutable: 'C:/tools/claude.exe', effort: 'xhigh', thinking: { type: 'adaptive', display: 'omitted' },
      mcpServers: { dsh: { type: 'sdk', name: 'dsh' } },
    })
    expect(queries[0]?.options.env?.['CLAUDE_CODE_MAX_OUTPUT_TOKENS']).toBe('512')
  })

  it.each([
    [{ temperature: 0 }, 'UNSUPPORTED_OPTION', 'The Claude Code route cannot set a temperature'],
    [{ stop: ['END'] }, 'UNSUPPORTED_OPTION', 'The Claude Code route cannot set stop sequences'],
    [{ reasoningEffort: ReasoningEffortId('off') }, 'UNSUPPORTED_REASONING_EFFORT', 'Claude Code has no reasoning effort "off"'],
  ])('refuses %j before any process starts', async (extra, code, message) => {
    const { runtime, queries, children } = fakeRuntime([{}])
    await expect(collect(streamTurn(runtime, request(extra), false))).rejects.toMatchObject({ code, message })
    expect([queries.length, children.length]).toEqual([0, 0])
  })
})

describe('Claude Code model turn', () => {
  it('hands the usage limits a request reports to the runtime', async () => {
    const info = { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.4 } as const
    const limit = message({ type: 'rate_limit_event', rate_limit_info: info })
    const { runtime, rateLimits } = fakeRuntime([{ messages: [limit, ...textReply('ok')] }])
    await collect(streamTurn(runtime, request(), false))
    expect(rateLimits).toEqual([info])
  })

  it('sends the rendered prompt as one user message, streams the response, and ends the process before it returns', async () => {
    const { runtime, queries, children, teardownFailures } = fakeRuntime([{ messages: textReply('ok') }], {}, { exitOnTerminate: false })
    const turn = streamTurn(runtime, request({ system: 'Be brief.' }), false)
    const chunks: StreamChunk[] = []
    let returned = false
    const reading = (async () => {
      for await (const chunk of turn) chunks.push(chunk)
      returned = true
    })()
    await vi.waitFor(() => { expect(children[0]?.terminated).toBe(1) })
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(returned).toBe(false)
    children[0]?.exit()
    await reading
    expect(queries[0]?.options.systemPrompt).toBe(`Be brief.\n\n${CONVERSATION_FORMAT}`)
    expect(await promptOf(queries[0])).toEqual([{
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: '<dsh-message role="user">\nhi\n</dsh-message>' }] },
      parent_tool_use_id: null,
    }])
    expect(queries[0]?.closed).toBe(true)
    expect(teardownFailures).toEqual([])
  })

  it('ends the process when the consumer stops reading', async () => {
    const { runtime, queries, children } = fakeRuntime([{ messages: textReply('ok') }])
    for await (const chunk of streamTurn(runtime, request(), false)) {
      if (chunk.type === 'block-start') break
    }
    expect(queries[0]?.closed).toBe(true)
    expect(children[0]?.terminated).toBe(1)
  })

  it('refuses two tools the CLI would declare under one name before any process starts', async () => {
    const { runtime, queries } = fakeRuntime([{}])
    const long = 'b'.repeat(60)
    const tools = [long, declaredToolName(long)].map(name => ({ name, description: '', parameters: {} }))
    await expect(collect(streamTurn(runtime, request({ tools }), false))).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(queries).toHaveLength(0)
  })

  it('starts no process for a request or plugin that is already cancelled', async () => {
    const cancelled = new AbortController()
    cancelled.abort()
    const requestCancelled = fakeRuntime([{ messages: textReply('ok') }])
    await expect(collect(streamTurn(requestCancelled.runtime, request({ signal: cancelled.signal }), false))).rejects.toMatchObject({ code: 'ABORTED' })
    const disposed = fakeRuntime([{ messages: textReply('ok') }])
    disposed.lifetime.abort()
    await expect(collect(streamTurn(disposed.runtime, request(), false))).rejects.toMatchObject({ code: 'ABORTED' })
    expect([requestCancelled.queries.length, disposed.queries.length, disposed.children.length]).toEqual([0, 0, 0])
  })

  it('starts no process when the plugin is disposed while the working directory is being prepared', async () => {
    const { runtime, lifetime, queries, children } = fakeRuntime([{ messages: textReply('ok') }])
    const directory = Promise.withResolvers<string>()
    const waiting = { ...runtime, workDirectory: () => directory.promise }
    const turn = expect(collect(streamTurn(waiting, request(), false))).rejects.toMatchObject({ code: 'ABORTED' })
    const discovery = expect(discover(waiting)).rejects.toMatchObject({ code: 'ABORTED' })
    lifetime.abort()
    directory.resolve('/work')
    await Promise.all([turn, discovery])
    expect([queries.length, children.length]).toEqual([0, 0])
  })

  it('refuses the response and ends the process when that process reports an API key', async () => {
    const init = message({ type: 'system', subtype: 'init', apiKeySource: 'ANTHROPIC_API_KEY' })
    const { runtime, queries, children } = fakeRuntime([{ messages: [init, ...textReply('ok')] }])
    await expect(collect(streamTurn(runtime, request(), false))).rejects.toMatchObject({
      code: 'MISSING_CREDENTIAL', message: SUBSCRIPTION_REQUIRED_MESSAGE,
    })
    expect(queries[0]?.closed).toBe(true)
    expect(children[0]?.terminated).toBe(1)
  })

  it('reports cancellation during the response as ABORTED, forwards it to the query, and ends the process', async () => {
    const cancel = new AbortController()
    const thrown = new Error('aborted by the SDK')
    const { runtime, queries, children } = fakeRuntime([{ messages: [...textReply('ok').slice(0, 2), thrown] }])
    const seen: string[] = []
    const reading = (async () => {
      for await (const chunk of streamTurn(runtime, request({ signal: cancel.signal }), false)) {
        seen.push(chunk.type)
        cancel.abort()
      }
    })()
    await expect(reading).rejects.toMatchObject({ code: 'ABORTED', cause: thrown })
    expect(seen).toEqual(['block-start'])
    expect(queries[0]?.options.abortController?.signal.aborted).toBe(true)
    expect(queries[0]?.closed).toBe(true)
    expect(children[0]?.terminated).toBe(1)
  })

  it('fails with TIMEOUT when Claude Code stays silent past the idle limit, and ends the process', async () => {
    vi.useFakeTimers()
    const { runtime, queries, children } = fakeRuntime([{ silent: true }], { streamIdleTimeoutMs: 1000 })
    const reading = collect(streamTurn(runtime, request(), false))
    const failed = expect(reading).rejects.toMatchObject({ code: 'TIMEOUT', message: 'Claude Code sent nothing for 1000ms' })
    await vi.advanceTimersByTimeAsync(1000)
    await failed
    expect(queries[0]?.options.abortController?.signal.aborted).toBe(true)
    expect(children[0]?.terminated).toBe(1)
  })

  it('wraps a query that fails to start or fails mid-response', async () => {
    const boom = new Error('spawn ENOENT')
    const starting = fakeRuntime([{ onCreate: () => { throw boom } }])
    await expect(collect(streamTurn(starting.runtime, request(), false))).rejects.toMatchObject({ code: 'TRANSPORT', cause: boom })
    const running = fakeRuntime([{ messages: [new Error('pipe closed')] }])
    await expect(collect(streamTurn(running.runtime, request(), false))).rejects.toMatchObject({
      code: 'TRANSPORT', message: 'Claude Code request failed: pipe closed',
    })
    expect(running.queries[0]?.closed).toBe(true)
    expect(running.children[0]?.terminated).toBe(1)
    const cut = fakeRuntime([{ messages: textReply('cut').slice(0, 3) }])
    await expect(collect(streamTurn(cut.runtime, request(), false))).rejects.toMatchObject({ code: 'STREAM_CLOSED' })
  })

  it('reports a query that cannot be closed and a process that cannot be observed, and still delivers the response', async () => {
    const closeError = new Error('already closed')
    const lost = new Error('lost')
    const { runtime, teardownFailures } = fakeRuntime([{ messages: textReply('ok'), closeError }], {}, { waitError: lost })
    const chunks = await collect(streamTurn(runtime, request(), false))
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(teardownFailures).toEqual([closeError, lost])
  })
})

describe('Claude Code discovery', () => {
  it('reads models and account from the handshake without sending a prompt, then ends the process', async () => {
    const { runtime, queries, children } = fakeRuntime([{}])
    expect(await discover(runtime)).toEqual(DISCOVERY)
    expect(queries[0]?.options).toMatchObject({ cwd: '/work', tools: [], settingSources: [], strictMcpConfig: true, persistSession: false })
    expect(queries[0]?.options).not.toHaveProperty('model')
    expect(await promptOf(queries[0])).toEqual([])
    expect(queries[0]?.closed).toBe(true)
    expect(children[0]?.terminated).toBe(1)
  })

  it('reports a failed handshake as a transport failure and a disposed plugin as ABORTED', async () => {
    const failed = fakeRuntime([{ discovery: new Error('exit 1') }])
    await expect(discover(failed.runtime)).rejects.toMatchObject({ code: 'TRANSPORT', message: 'Claude Code request failed: exit 1' })
    expect(failed.queries[0]?.closed).toBe(true)
    const disposed = fakeRuntime([{}])
    disposed.lifetime.abort()
    await expect(discover(disposed.runtime)).rejects.toMatchObject({ code: 'ABORTED' })
    expect(disposed.queries).toHaveLength(0)
  })

  it('fails with TIMEOUT when the CLI does not answer within the discovery limit, and ends the process', async () => {
    vi.useFakeTimers()
    const { runtime, queries, children } = fakeRuntime([{ silent: true }], { discoveryTimeoutMs: 500 })
    const failed = expect(discover(runtime)).rejects.toMatchObject({
      code: 'TIMEOUT', message: 'Claude Code did not report its models and account for 500ms',
    })
    await vi.advanceTimersByTimeAsync(500)
    await failed
    expect(queries[0]?.closed).toBe(true)
    expect(children[0]?.terminated).toBe(1)
  })
})

describe('waiting under cancellation', () => {
  it('returns the work when no signal is given or the signal stays quiet, and removes its listener', async () => {
    expect(await orAborted(Promise.resolve(1), undefined)).toBe(1)
    const controller = new AbortController()
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    expect(await orAborted(Promise.resolve(2), controller.signal)).toBe(2)
    expect(removed).toHaveBeenCalledOnce()
  })

  it('rejects with the signal reason when it aborts first or was already aborted, without stopping the work', async () => {
    const work = Promise.withResolvers<number>()
    const controller = new AbortController()
    const waiting = orAborted(work.promise, controller.signal)
    controller.abort(new Error('stop waiting'))
    await expect(waiting).rejects.toThrow('stop waiting')
    await expect(orAborted(work.promise, controller.signal)).rejects.toThrow('stop waiting')
    work.resolve(3)
    expect(await work.promise).toBe(3)
  })
})
