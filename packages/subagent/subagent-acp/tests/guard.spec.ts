import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { PROTOCOL_VERSION, type SessionConfigOption, type SessionUpdate } from '@agentclientprotocol/sdk'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRun } from '@deepseek-ai/dsh-subagent'
import type { SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import { spawnSubprocess } from '@deepseek-ai/dsh-subprocess-local/src/spawn.ts'
import {
  acpConfigurationFailure, DEFAULT_DISPOSE_EOF_GRACE_MS, DEFAULT_DISPOSE_GRACE_MS, startAcpRun, type AcpRunGuard,
  type AcpRunSpec,
} from '../src/run.ts'

/**
 * What the run client refuses to accept from a child: tools outside its allowance, an unconfirmed session
 * configuration, and unbounded output. The child is the scripted mock ACP server in a real process.
 */

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))
const parent = { id: 'parent', session: { header: { cwd: process.cwd() } } } as Partial<Agent> as Agent

const GUARD: AcpRunGuard = {
  allowedToolKinds: ['read', 'search'], requiredConfig: {}, maxMessageBytes: 1_048_576, maxOutputLength: 1_048_576,
}

const runs: SubagentRun[] = []
afterEach(async () => { await Promise.all(runs.splice(0).map(run => run.dispose())) })

interface Setup {
  readonly guard?: Partial<AcpRunGuard>
  readonly spec?: Partial<AcpRunSpec>
}

async function start(env: Record<string, string>, { guard, spec }: Setup = {}): Promise<SubagentRun> {
  const run = await startAcpRun(
    { prompt: [{ type: 'text', text: 'p' }], parent, signal: new AbortController().signal },
    {
      command: process.execPath,
      args: [mockServer],
      cwd: process.cwd(),
      permission: 'reject',
      env,
      disposeEofGraceMs: DEFAULT_DISPOSE_EOF_GRACE_MS,
      disposeGraceMs: DEFAULT_DISPOSE_GRACE_MS,
      spawn: request => spawnSubprocess(request),
      ...guard === undefined ? {} : { guard: { ...GUARD, ...guard } },
      ...spec,
    },
  )
  runs.push(run)
  return run
}

function updates(...values: SessionUpdate[]): Record<string, string> {
  return { MOCK_UPDATES: JSON.stringify(values) }
}

const mode = (currentValue: string): SessionConfigOption => (
  { id: 'mode', name: 'Mode', type: 'select', currentValue, options: [{ value: currentValue, name: currentValue }] }
)

const output = (text: string) => [{ type: 'text', text }]

describe('text sent before the prompt', () => {
  it.each([
    ['is left out of the answer of a guarded run', { guard: {} }, 'answer'],
    ['stays in the answer of a run without a guard', {}, 'loaded 3 skills. answer'],
  ])('%s', async (_case, setup, answer) => {
    const run = await start({ MOCK_STARTUP_TEXT: 'loaded 3 skills. ', MOCK_TEXT: 'answer' }, setup)
    await expect(run.result).resolves.toEqual({ output: output(answer), stopReason: 'completed' })
  })
})

describe('a child that requires a sign-in', () => {
  const product = { product: 'Example CLI', signInCommand: 'example login' }
  const diagnostic = (stage: string): string => `Subagent failure (provider: Example CLI; stage: ${stage}; `
    + 'category: authentication). Ask the user to sign in with `example login` in a terminal; do not run it yourself.'

  it('rejects the start with the command the user has to run', async () => {
    await expect(start({ MOCK_AUTH_REQUIRED: 'session' }, { spec: product }))
      .rejects.toThrow(`subagent-acp: ${diagnostic('new-session')}`)
  })

  it('fails a prompt with the command the user has to run', async () => {
    const run = await start({ MOCK_AUTH_REQUIRED: 'prompt' }, { spec: product })
    await expect(run.result).resolves.toEqual({ output: [], diagnostic: diagnostic('prompt'), stopReason: 'error' })
  })

  it('names no command when the caller knows none', async () => {
    await expect(start({ MOCK_AUTH_REQUIRED: 'session' }))
      .rejects.toThrow(/^subagent-acp: Subagent failure \(provider: ACP; stage: new-session; category: authentication\)$/u)
  })
})

describe('allowed tool kinds', () => {
  it('accept allowed tools, and other tools that did not run', async () => {
    const run = await start({
      ...updates(
        { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'read', kind: 'read', status: 'pending' },
        { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'in_progress' },
        { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' },
        { sessionUpdate: 'tool_call', toolCallId: 'b', title: 'late kind' },
        { sessionUpdate: 'tool_call_update', toolCallId: 'b', kind: 'search', status: 'completed' },
        { sessionUpdate: 'tool_call', toolCallId: 'c', title: 'edit', kind: 'edit', status: 'pending' },
        { sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'failed' },
      ),
      MOCK_TEXT: 'answer',
    }, { guard: {} })
    await expect(run.result).resolves.toEqual({ output: output('answer'), stopReason: 'completed' })
  })

  it.each<[string, SessionUpdate, string]>([
    ['a forbidden kind that starts', { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', kind: 'execute', status: 'in_progress' }, 'execute'],
    ['a forbidden kind that completed', { sessionUpdate: 'tool_call_update', toolCallId: 'a', kind: 'edit', status: 'completed' }, 'edit'],
    ['a call that never named its kind', { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', status: 'in_progress' }, 'unknown'],
  ])('end the run on %s and terminate the child', async (_case, update, kind) => {
    // The child would hang for ever, so the settled result and the disposal prove that it was not waited for.
    const run = await start({ ...updates(update), MOCK_HANG: '1', MOCK_IGNORE_CANCEL: '1' }, { guard: {} })
    await expect(run.result).resolves.toMatchObject({
      diagnostic: `Subagent failure (provider: ACP; stage: prompt; category: forbidden-tool; tool kind: ${kind})`,
      stopReason: 'error',
    })
  })
})

describe('a tool call that started as an allowed kind', () => {
  const started: SessionUpdate = { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', kind: 'read', status: 'in_progress' }

  it.each<[string, SessionUpdate[]]>([
    ['another kind without a status, then failure', [
      { sessionUpdate: 'tool_call_update', toolCallId: 'a', kind: 'execute' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'failed' },
    ]],
    ['another kind together with failure', [{ sessionUpdate: 'tool_call_update', toolCallId: 'a', kind: 'execute', status: 'failed' }]],
    ['another kind as if it were new', [{ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', kind: 'execute' }]],
  ])('ends the run when it reports %s', async (_case, later) => {
    const run = await start({ ...updates(started, ...later), MOCK_HANG: '1' }, { guard: {} })
    await expect(run.result).resolves.toMatchObject({
      diagnostic: 'Subagent failure (provider: ACP; stage: prompt; category: forbidden-tool; tool kind: execute)', stopReason: 'error',
    })
  })
})

describe('a session update that cannot be read', () => {
  const update = (value: unknown): string => (
    `${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: value } })}\n`
  )

  it.each([
    ['a tool status ACP does not define', update({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', kind: 'read', status: 'running' })],
    ['a tool kind ACP does not define', update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', kind: 'shell' })],
    ['a tool call without its title', update({ sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'execute', status: 'completed' })],
    ['a tool call without its id', update({ sessionUpdate: 'tool_call_update', status: 'completed' })],
    ['a configuration without its options', update({ sessionUpdate: 'config_option_update' })],
    ['an update without its type', update({ toolCallId: 'a' })],
    ['a notification without parameters', '{"jsonrpc":"2.0","method":"session/update"}\n'],
    ['a batch', `[${update({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', status: 'completed' }).trim()}]\n`],
  ])('ends a guarded run on %s', async (_case, MOCK_RAW_OUTPUT) => {
    const run = await start({ MOCK_RAW_OUTPUT, MOCK_HANG: '1' }, { guard: {} })
    await expect(run.result).resolves.toMatchObject({
      diagnostic: 'Subagent failure (provider: ACP; stage: prompt; category: protocol)', stopReason: 'error',
    })
  })

  it('is no reason to end a run without a guard', async () => {
    const run = await start({ MOCK_TEXT: 'answer', MOCK_RAW_OUTPUT: update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'running' }) })
    await expect(run.result).resolves.toEqual({ output: output('answer'), stopReason: 'completed' })
  })

  it('does not include updates of another type, other content, or output that is no JSON', async () => {
    const run = await start({
      MOCK_TEXT: 'answer',
      MOCK_RAW_OUTPUT: `Welcome\n\n${update({ sessionUpdate: 'later_type' })}${
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: '', mimeType: 'image/png' } })}`,
    }, { guard: {} })
    await expect(run.result).resolves.toEqual({ output: output('answer'), stopReason: 'completed' })
  })
})

describe('output that is no protocol message', () => {
  it('does not reach the stderr of the Host in a guarded run', async () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => { printed.mockRestore() })
    const MOCK_RAW_OUTPUT = 'Welcome\n"someone@example.com"\n7\nnull\n{"account":"someone@example.com"}\n'
    const run = await start({ MOCK_TEXT: 'answer', MOCK_RAW_OUTPUT }, { guard: {} })
    await expect(run.result).resolves.toEqual({ output: output('answer'), stopReason: 'completed' })
    expect(printed).not.toHaveBeenCalled()
  })
})

describe('the Host failure sink', () => {
  it('receives a guarded failure behind its safe facts, and any other as it is', async () => {
    const failures: Error[] = []
    const onError = (error: Error): void => { failures.push(error) }
    const env = { MOCK_AUTH_REQUIRED: 'prompt', MOCK_ERROR_TEXT: 'someone@example.com' }
    await (await start(env, { guard: {}, spec: { onError } })).result
    await (await start(env, { spec: { onError } })).result
    const [guarded, plain] = failures
    expect(guarded!.message).toBe('subagent-acp: Subagent failure (provider: ACP; stage: prompt; category: authentication)')
    expect(guarded!.cause).toMatchObject({ code: -32_000, message: expect.stringContaining('someone@example.com') as string })
    expect(plain!.message).toContain('someone@example.com')
  })
})

describe('a forbidden tool reported around the answer', () => {
  const forbidden = 'Subagent failure (provider: ACP; stage: prompt; category: forbidden-tool; tool kind: execute)'
  const line = (message: object): string => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`
  const toolLine = line({
    method: 'session/update',
    params: {
      sessionId: 's',
      update: { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', kind: 'execute', status: 'completed' },
    },
  })

  /** A child on pipes whose answer to the prompt is `answer(id)`, written as one chunk. */
  async function child(answer: (id: unknown) => string) {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const replies: Record<string, (id: unknown) => string> = {
      'initialize': id => line({ id, result: { protocolVersion: PROTOCOL_VERSION } }),
      'session/new': id => line({ id, result: { sessionId: 's' } }),
      'session/prompt': answer,
    }
    const requests = createInterface({ input: stdin })
    // Disposal closes the pipe while the cancel notification may still be queued, as with a child that already left.
    requests.on('error', () => {})
    requests.on('line', (text) => {
      const { id, method } = JSON.parse(text) as { id: unknown; method: string }
      const reply = replies[method]
      if (reply !== undefined) stdout.write(reply(id))
    })
    const terminated = Promise.withResolvers<undefined>()
    const terminate = vi.fn(() => { terminated.resolve(undefined) })
    const onError = vi.fn()
    const run = await start({}, {
      guard: {},
      spec: {
        onError,
        spawn: () => ({
          control: undefined, stdin, stdout, stderr: undefined, collected: {}, terminate,
          done: Promise.withResolvers<SubprocessOutcome>().promise,
          waitForExit: () => Promise.resolve(true),
        }),
      },
    })
    return { run, stdout, terminated: terminated.promise, onError }
  }

  it('fails the result when the report comes before the answer, even in the same chunk', async () => {
    const { run, terminated } = await child(id => `${toolLine}${line({ id, result: { stopReason: 'end_turn' } })}`)
    await expect(run.result).resolves.toMatchObject({ diagnostic: forbidden, stopReason: 'error' })
    await terminated
  })

  it('ends the child and reports to the Host log when the report comes after the answer', async () => {
    const { run, stdout, terminated, onError } = await child(id => line({ id, result: { stopReason: 'end_turn' } }))
    await expect(run.result).resolves.toMatchObject({ stopReason: 'completed' })
    stdout.write(toolLine)
    await terminated
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: `subagent-acp: ${forbidden}` }), 'error')
  })
})

describe('required session configuration', () => {
  const requiredConfig = { mode: 'read-only' }

  it('accepts a session that reports the required value and keeps it', async () => {
    const run = await start({
      MOCK_CONFIG_OPTIONS: JSON.stringify([mode('read-only')]),
      ...updates({ sessionUpdate: 'config_option_update', configOptions: [mode('read-only')] }),
      MOCK_TEXT: 'answer',
    }, { guard: { requiredConfig } })
    await expect(run.result).resolves.toMatchObject({ stopReason: 'completed' })
  })

  it.each([
    ['another value', { MOCK_CONFIG_OPTIONS: JSON.stringify([mode('build')]) }],
    ['no configuration', {}],
  ])('rejects the start on %s', async (_case, env) => {
    await expect(start(env, { guard: { requiredConfig: { ...requiredConfig, second: 'x' } } }))
      .rejects.toThrow('subagent-acp: Subagent failure (provider: ACP; stage: new-session; category: session-config)')
  })

  it('ends the run when the child leaves the required value', async () => {
    const run = await start({
      MOCK_CONFIG_OPTIONS: JSON.stringify([mode('read-only')]),
      ...updates({ sessionUpdate: 'config_option_update', configOptions: [mode('build')] }),
      MOCK_HANG: '1',
    }, { guard: { requiredConfig } })
    await expect(run.result).resolves.toMatchObject({
      diagnostic: 'Subagent failure (provider: ACP; stage: prompt; category: session-config)', stopReason: 'error',
    })
  })
})

describe('output limits', () => {
  const diagnostic = 'Subagent failure (provider: ACP; stage: prompt; category: output-limit)'

  it('accept a long message below them', async () => {
    const answer = 'x'.repeat(300_000)
    const run = await start({ MOCK_REPEAT_TEXT: '300000' }, { guard: {} })
    await expect(run.result).resolves.toEqual({ output: output(answer), stopReason: 'completed' })
  })

  it('end the run on a protocol message over the bound', async () => {
    const run = await start({ MOCK_REPEAT_TEXT: '4000', MOCK_HANG: '1' }, { guard: { maxMessageBytes: 2_000 } })
    await expect(run.result).resolves.toEqual({ output: [], diagnostic, stopReason: 'error' })
  })

  it('reject the start when the first message is over the bound', async () => {
    await expect(start({}, { guard: { maxMessageBytes: 10 } }))
      .rejects.toThrow('subagent-acp: Subagent failure (provider: ACP; stage: initialize; category: output-limit)')
  })

  it('end the run when the answer is over the bound', async () => {
    const run = await start({ MOCK_REPEAT_TEXT: '4000', MOCK_HANG: '1' }, { guard: { maxOutputLength: 3_999 } })
    await expect(run.result).resolves.toEqual({ output: [], diagnostic, stopReason: 'error' })
  })

  it('count the ids of the tool calls it has to remember', async () => {
    const run = await start({
      ...updates({ sessionUpdate: 'tool_call', toolCallId: 'x'.repeat(20), title: 'read', kind: 'read' }),
      MOCK_HANG: '1',
    }, { guard: { maxOutputLength: 19 } })
    await expect(run.result).resolves.toMatchObject({ diagnostic, stopReason: 'error' })
  })
})

describe('acpConfigurationFailure', () => {
  it('names the product it was given', () => {
    expect(acpConfigurationFailure(new Error('x'), { product: 'Example CLI' }).message)
      .toBe('subagent-acp: Subagent failure (provider: Example CLI; stage: initialize; category: configuration)')
  })
})
