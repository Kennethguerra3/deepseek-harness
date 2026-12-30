import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { AgentAccountError } from '@deepseek-ai/dsh-agent-accounts'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import { AntigravityError, AntigravityRunError } from '../src/failure.ts'
import { headlessArguments, startAntigravityRun, textTask, type AntigravityRunSpec } from '../src/run.ts'
import { INIT, result, ScriptedCli, step, toolCall } from './scripted-cli.ts'

const TASK: ContentBlock[] = [{ type: 'text', text: 'do the task' }]

function harness(overrides: Partial<AntigravityRunSpec> = {}, prompt = TASK) {
  const abort = new AbortController()
  const processes: ScriptedCli[] = []
  const onError = vi.fn<AntigravityRunSpec['onError']>()
  const explainFailure = vi.fn<NonNullable<AntigravityRunSpec['account']>['explainFailure']>()
  const spec: AntigravityRunSpec = {
    executable: '/bin/agy', cwd: '/w', env: { A: '1' }, disposeGraceMs: 20, onError, account: { explainFailure },
    limits: { maxEventLength: 10_000, maxAnswerLength: 1_000 },
    spawn: (request) => {
      const process = new ScriptedCli(request)
      processes.push(process)
      return process
    },
    ...overrides,
  }
  // The run reads only the prompt and the signal; the parent belongs to the service.
  const request = { prompt, signal: abort.signal } as SubagentStartRequest
  const starting = startAntigravityRun(request, spec)
  starting.catch(() => {})
  const publish = async () => {
    processes[0]!.print(INIT)
    return starting
  }
  return { abort, processes, onError, explainFailure, starting, publish, cli: () => processes[0]! }
}

async function rejection(work: Promise<unknown>): Promise<unknown> {
  return work.then(() => expect.unreachable('expected a rejection'), (error: unknown) => error)
}

describe('the task and arguments', () => {
  it('accepts only text blocks with some text', () => {
    expect(textTask([{ type: 'text', text: 'a' }, { type: 'text', text: '' }])).toEqual(['a', ''])
    for (const prompt of [[], [{ type: 'text', text: ' \n' }], [{ type: 'reasoning', text: 'x' }]] satisfies ContentBlock[][]) {
      expect(() => textTask(prompt)).toThrow(expect.objectContaining({ name: 'AntigravityError', code: 'ANTIGRAVITY_INVALID_TASK' }))
    }
  })

  const fixed = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--no-server']

  it('denies every change for the session unless a mode is configured', () => {
    const [settings, ...rest] = headlessArguments({}).slice(fixed.length)
    expect(headlessArguments({}).slice(0, fixed.length)).toEqual(fixed)
    expect(rest).toEqual([])
    expect(settings).toMatch(/^--settings=/u)
    expect(JSON.parse(settings!.slice('--settings='.length))).toEqual({
      agentMode: '', allowNonWorkspaceAccess: false,
      permissions: { deny: ['write_file(*)', 'command(*)', 'unsandboxed(*)', 'mcp(*)', 'execute_url(*)', 'read_url(*)'] },
    })
    expect(headlessArguments({ model: 'gemini-helium-low', mode: 'accept-edits' }))
      .toEqual([...fixed, '--model=gemini-helium-low', '--mode=accept-edits'])
  })

  it('keeps a model that looks like an option inside the value of --model', () => {
    const args = headlessArguments({ model: '--dangerously-skip-permissions' })
    expect(args).toContain('--model=--dangerously-skip-permissions')
    expect(args).not.toContain('--dangerously-skip-permissions')
  })

  it('sends the task as one input line in the workspace, not as an argument', async () => {
    const { cli, publish } = harness({}, [{ type: 'text', text: '/first\nline' }, { type: 'text', text: 'second' }])
    await publish()
    const { stdio, ...spec } = cli().spec
    expect(spec).toEqual({ argv: ['/bin/agy', ...headlessArguments({})], cwd: '/w', graceMs: 20, env: { A: '1' } })
    expect(stdio).toEqual({
      stdin: { data: '{"event":"user","message":{"content":[{"type":"text","text":"/first\\nline"},{"type":"text","text":"second"}]}}\n' },
      stdout: 'pipe', stderr: 'inherit',
    })
  })
})

describe('a published run', () => {
  it('returns the answer of the turn and ignores events it does not name', async () => {
    const { cli, publish, onError } = harness()
    const run = await publish()
    cli().stdout.write('\n')
    cli().print({ event: 'heartbeat' }, INIT, step(1, undefined, 'system_message'), { event: 'step_update', step_update: { step_type: 'checkpoint', text_delta: 'x' } }, step(2, 'par'), result({ status: 'SUCCESS', response: 'the answer\n' }))
    expect(await run.result).toEqual({ output: [{ type: 'text', text: 'the answer\n' }], stopReason: 'completed' })
    expect(onError).not.toHaveBeenCalled()
    await run.dispose()
    expect(cli().terminations).toBeGreaterThan(0)
  })

  it('returns the token counts of the result, keeping only numeric counts that settlement accepts', async () => {
    for (const [usage, expected] of [
      [{ input_tokens: 1_200, output_tokens: 40, cache_read_tokens: 900 }, { inputTokens: 1_200, outputTokens: 40 }],
      [{ input_tokens: 'many', output_tokens: 3 }, { outputTokens: 3 }],
      [{ input_tokens: -1 }, undefined],
      [{ input_tokens: null, output_tokens: '7' }, undefined],
      ['unreadable', undefined],
    ] as const) {
      const { cli, publish } = harness()
      const run = await publish()
      cli().print(result({ status: 'SUCCESS', response: 'ok', usage }))
      const settled = await run.result
      expect(settled).toMatchObject({ output: [{ text: 'ok' }], stopReason: 'completed' })
      expect(settled.usage).toEqual(expected)
    }
  })

  it('keeps the token counts of a failed turn', async () => {
    const { cli, publish } = harness({ account: undefined })
    const run = await publish()
    cli().print(result({ status: 'ERROR', usage: { input_tokens: 10, output_tokens: 1 } }))
    expect(await run.result).toMatchObject({ stopReason: 'error', usage: { inputTokens: 10, outputTokens: 1 } })
  })

  it('reads events split anywhere, including inside a character, and a last line without a terminator', async () => {
    const { cli, publish } = harness()
    const run = await publish()
    const bytes = Buffer.from(JSON.stringify(result({ status: 'SUCCESS', response: 'año' })))
    const split = bytes.indexOf(0xC3) + 1
    cli().stdout.write(bytes.subarray(0, split))
    cli().stdout.write(bytes.subarray(split))
    cli().exit(0)
    expect(await run.result).toMatchObject({ output: [{ text: 'año' }], stopReason: 'completed' })
  })

  it('reads a text stream', async () => {
    const { cli, publish } = harness()
    cli().stdout.setEncoding('utf8')
    const run = await publish()
    cli().print(result({ status: 'SUCCESS', response: 'ok' }))
    expect(await run.result).toMatchObject({ stopReason: 'completed' })
  })

  it('reports a failed turn with the text so far, fixed facts for the model, and the CLI text for the Host only', async () => {
    const { cli, publish, onError, explainFailure } = harness()
    const run = await publish()
    cli().print(step(1, 'first'), step(3, 'sec'), step(3, 'ond'), step(5, ' '), result({ status: 'ERROR', error: 'C:/Users/someone quota' }))
    const diagnostic = 'Product subagent failure (product: Antigravity; stage: turn; category: product-error; status: ERROR)'
    expect(await run.result).toEqual({ output: [{ type: 'text', text: 'second' }], diagnostic, stopReason: 'error' })
    const failure = onError.mock.calls[0]![0]
    expect(failure).toMatchObject({ code: 'ANTIGRAVITY_RUN_FAILED', cause: 'C:/Users/someone quota' })
    expect(explainFailure).toHaveBeenCalledWith(failure, diagnostic, expect.any(AbortSignal))
  })

  it('names a status it does not know only as unknown', async () => {
    const { cli, publish } = harness({ account: undefined })
    const run = await publish()
    cli().print(result({ status: 'EXPLODED at /home/me' }))
    expect(await run.result).toMatchObject({ output: [], diagnostic: expect.stringContaining('status: unknown)') as string })
  })

  it('explains a failed turn with the sign-in command while the CLI is signed out', async () => {
    const { cli, publish, explainFailure, onError } = harness()
    const signedOut = new AgentAccountError('sign in first', 'AGENT_ACCOUNT_SIGNED_OUT')
    explainFailure.mockResolvedValue(signedOut)
    const run = await publish()
    cli().exit(1)
    expect(await run.result).toEqual({ output: [], diagnostic: 'sign in first', stopReason: 'error' })
    expect(onError).toHaveBeenCalledWith(signedOut, 'error')
  })

  it.each([
    ['a success without an answer', (cli: ScriptedCli) => { cli.print(result({ status: 'SUCCESS' })) }, 'invalid-result'],
    ['a line that is not JSON', (cli: ScriptedCli) => { cli.stdout.write('panic\n') }, 'protocol'],
    ['a line that is not an event', (cli: ScriptedCli) => { cli.print([1]) }, 'protocol'],
    ['a malformed step', (cli: ScriptedCli) => { cli.print({ event: 'step_update' }) }, 'protocol'],
    ['an answer step without an index', (cli: ScriptedCli) => {
      cli.print({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'x' } })
    }, 'protocol'],
    ['streamed text over its limit', (cli: ScriptedCli) => { cli.print(step(1, 'x'.repeat(600)), step(1, 'x'.repeat(600))) }, 'output-limit'],
    ['a final answer over its limit', (cli: ScriptedCli) => { cli.print(result({ status: 'SUCCESS', response: 'x'.repeat(1_001) })) }, 'output-limit'],
    ['a line over its limit, before the line ends', (cli: ScriptedCli) => {
      cli.stdout.write('x'.repeat(6_000))
      cli.stdout.write('x'.repeat(6_000))
    }, 'output-limit'],
    ['a malformed result', (cli: ScriptedCli) => { cli.print({ event: 'result', result: {} }) }, 'protocol'],
    ['a process that never started', (cli: ScriptedCli) => { cli.fail(new Error('EACCES')) }, 'process-start'],
  ])('settles as an error for %s, without asking for the sign-in status', async (_name, act, category) => {
    const { cli, publish, explainFailure } = harness()
    const run = await publish()
    act(cli())
    expect(await run.result).toMatchObject({ stopReason: 'error', diagnostic: expect.stringContaining(`category: ${category}`) as string })
    expect(explainFailure).not.toHaveBeenCalled()
    expect(cli().terminations).toBeGreaterThan(0)
  })

  it.each([
    ['exit code', (cli: ScriptedCli) => { cli.exit(2) }, 'category: process; exit code: 2)'],
    ['signal', (cli: ScriptedCli) => { cli.exit(null, 'SIGKILL') }, 'category: process; signal: SIGKILL)'],
    ['no exit facts while the process keeps running', (cli: ScriptedCli) => {
      cli.lingering = true
      cli.stdout.end()
    }, 'category: process)'],
    ['no exit facts once the process is unobservable', (cli: ScriptedCli) => {
      cli.lose(new Error('lost'))
      cli.stdout.end()
    }, 'category: process)'],
  ])('reports output that ends before the result with its %s', async (_name, act, expected) => {
    const { cli, publish } = harness()
    const run = await publish()
    act(cli())
    expect(await run.result).toMatchObject({ stopReason: 'error', diagnostic: expect.stringContaining(expected) as string })
  })

  it('ends the process and keeps the text so far when the request is cancelled', async () => {
    const { cli, publish, abort, onError, explainFailure } = harness()
    const run = await publish()
    cli().print(step(1, 'half'))
    await vi.waitFor(() => { expect(cli().stdout.readableLength).toBe(0) })
    await new Promise((resolve) => { setImmediate(resolve) })
    abort.abort(new Error('stop'))
    expect(cli().terminations).toBe(1)
    expect(await run.result).toEqual({ output: [{ type: 'text', text: 'half' }], stopReason: 'aborted' })
    expect(onError).not.toHaveBeenCalled()
    expect(explainFailure).not.toHaveBeenCalled()
  })

  it('settles as aborted when disposed early, and reports a range it can no longer observe', async () => {
    const { cli, publish } = harness()
    const run = await publish()
    cli().lose(new Error('lost'))
    await expect(run.dispose()).rejects.toMatchObject({ facts: { stage: 'teardown', category: 'unknown' }, cause: { message: 'lost' } })
    expect(await run.result).toMatchObject({ stopReason: 'aborted' })
  })
})

describe('the tools of a read-only run', () => {
  const answered = result({ status: 'SUCCESS', response: 'done' })

  // Recorded from version 1.6.5 on Windows with a personal account; only paths and conversation ids are replaced.
  it.each([
    ['a denied write', 'denied-write', 'No pude crear el archivo `x.txt`', { inputTokens: 32_404, outputTokens: 387 }],
    [
      'a read, then a denied command and edit', 'denied-changes', 'No pude completar ninguna de las tres tareas',
      { inputTokens: 6_965, outputTokens: 927 },
    ],
  ])('reads the events of a real run: %s', async (_name, file, answer, usage) => {
    const { cli, starting, onError } = harness({ limits: { maxEventLength: 10_000, maxAnswerLength: 2_000 } })
    cli().stdout.end(readFileSync(new URL(`fixtures/${file}.ndjson`, import.meta.url)))
    const settled = await (await starting).result
    expect(settled).toMatchObject({ stopReason: 'completed', output: [{ text: expect.stringContaining(answer) as string }] })
    // The result's usage, not the per-step usage the CLI also prints.
    expect(settled.usage).toEqual(usage)
    expect(onError).not.toHaveBeenCalled()
  })

  it('lets the agent read, and lets the CLI deny an attempt to change something', async () => {
    const { cli, publish } = harness()
    const run = await publish()
    cli().print(
      ...['read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name'].flatMap(name => [toolCall(name, 'ACTIVE'), toolCall(name, 'DONE')]),
      ...['write_file', 'edit_file', 'run_command'].flatMap(name => [toolCall(name, 'ACTIVE'), toolCall(name, 'ERROR')]),
      answered,
    )
    expect(await run.result).toMatchObject({ stopReason: 'completed' })
  })

  it.each([
    ['a denied tool that finished', toolCall('run_command', 'DONE'), 'run_command'],
    ['a denied tool in a state the CLI does not document', toolCall('write_file', 'WAITING'), 'write_file'],
    ['a denied tool without a state', toolCall('edit_file', 'ACTIVE', { state: undefined }), 'edit_file'],
    ['a tool no deny rule covers, as it starts', toolCall('generate_image', 'ACTIVE'), 'generate_image'],
    ['a tool no deny rule covers, after it failed', toolCall('execute_browser_javascript', 'ERROR'), 'execute_browser_javascript'],
    ['a web search', toolCall('search_web', 'ACTIVE'), 'search_web'],
    ['a web page read, although a rule denies it', toolCall('read_url_content', 'ACTIVE'), 'read_url_content'],
    ['a connector tool, although a rule denies it', toolCall('call_mcp_tool', 'ACTIVE'), 'call_mcp_tool'],
    ['a tool this provider does not know', toolCall('tool_of_a_later_version', 'ACTIVE'), 'tool_of_a_later_version'],
    ['a read-only name that hides another one', toolCall('read_file', 'ACTIVE', { tool_info: { name: 'schedule' } }), 'schedule'],
    ['a tool in a step of another type', toolCall('schedule', 'ACTIVE', { step_type: 'later_type' }), 'schedule'],
    ['a tool step without a name', toolCall('x', 'ACTIVE', { tool_name: undefined, tool_info: {} }), 'an unnamed tool'],
    ['a subagent', toolCall('read_file', 'ACTIVE', { subagent_info: { subagents: [] } }), 'a subagent'],
  ])('ends the process at %s', async (_name, event, used) => {
    const { cli, publish, onError, explainFailure } = harness()
    const run = await publish()
    cli().print(step(1, 'so far'), event, answered)
    expect(await run.result).toEqual({
      output: [{ type: 'text', text: 'so far' }], stopReason: 'error',
      diagnostic: 'Product subagent failure (product: Antigravity; stage: turn; category: read-only)',
    })
    expect(cli().terminations).toBeGreaterThan(0)
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ cause: `a read-only run used ${used}` }), 'error')
    expect(explainFailure).not.toHaveBeenCalled()
  })

  it('leaves the tools of a run with a configured mode to the CLI', async () => {
    const { cli, publish } = harness({ mode: 'accept-edits' })
    const run = await publish()
    cli().print(toolCall('write_file', 'DONE'), toolCall('generate_image', 'DONE'), answered)
    expect(await run.result).toMatchObject({ stopReason: 'completed' })
  })
})

describe('a run that does not become ready', () => {
  it('rejects an invalid task or a cancelled request before it starts anything', async () => {
    const invalid = harness({}, [])
    expect(await rejection(invalid.starting)).toBeInstanceOf(AntigravityError)
    expect(invalid.processes).toEqual([])
    const spawn = vi.fn<AntigravityRunSpec['spawn']>()
    const reason = new Error('stop')
    const request = { prompt: TASK, signal: AbortSignal.abort(reason) } as SubagentStartRequest
    const spec = { executable: 'agy', cwd: '/w', env: {}, disposeGraceMs: 20, limits: { maxEventLength: 1, maxAnswerLength: 1 }, spawn, onError: () => {}, account: undefined }
    expect(await rejection(startAntigravityRun(request, spec))).toBe(reason)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports a refused spawn', async () => {
    const cause = new Error('refused')
    const { starting } = harness({ spawn: () => { throw cause } })
    expect(await rejection(starting)).toMatchObject({ facts: { stage: 'initialize', category: 'process-start' }, cause })
  })

  it('rejects with what the CLI reported instead of a session, once its process has ended', async () => {
    const { cli, starting } = harness()
    cli().print(result({ status: 'ERROR', error: 'invalid model selection' }))
    const failure = await rejection(starting)
    expect(failure).toBeInstanceOf(AntigravityRunError)
    expect(failure).toMatchObject({
      message: 'subagent-antigravity: Product subagent failure (product: Antigravity; stage: initialize; category: product-error; status: ERROR)',
      cause: 'invalid model selection', signInMayExplain: true,
    })
    expect(cli().terminations).toBeGreaterThan(0)
  })

  it('rejects a CLI that starts working before it reports its session', async () => {
    const { cli, starting } = harness()
    cli().print(step(0, 'early'), INIT, result({ status: 'SUCCESS', response: 'done' }))
    expect(await rejection(starting)).toMatchObject({ facts: { stage: 'initialize', category: 'protocol' }, signInMayExplain: false })
    expect(cli().terminations).toBeGreaterThan(0)
  })

  const initWith = (init: Record<string, unknown>): object => ({ event: 'init', conversation_id: 'c1', init })

  it.each([
    [undefined, 'always-proceed'], [undefined, 'proceed-in-sandbox'], [undefined, 'auto'], [undefined, 'accept-edits'],
    [undefined, undefined], ['accept-edits', 'always-proceed'], ['auto', 'always-proceed'], ['auto', undefined],
    ['auto', 'a-later-mode'],
  ] as const)('ends the process when the CLI reports broader permissions: mode %s, reported %s', async (mode, reported) => {
    const { cli, starting, explainFailure } = harness(mode === undefined ? {} : { mode })
    cli().print(initWith({ cwd: '/w', permission_mode: reported }), result({ status: 'SUCCESS', response: 'changed files' }))
    const failure = await rejection(starting)
    expect(failure).toBeInstanceOf(AntigravityRunError)
    expect(failure).toMatchObject({
      code: 'ANTIGRAVITY_RUN_FAILED', facts: { stage: 'initialize', category: 'permission-mode' }, signInMayExplain: false,
      cause: expect.stringContaining(`permission mode ${JSON.stringify(reported)}`) as string,
    })
    expect(cli().terminations).toBeGreaterThan(0)
    expect(explainFailure).not.toHaveBeenCalled()
  })

  it.each([
    [undefined, 'request-review'], [undefined, 'strict'], ['accept-edits', 'request-review'], ['auto', 'proceed-in-sandbox'],
  ] as const)('publishes a run whose permissions fit its configuration: mode %s, reported %s', async (mode, reported) => {
    const { cli, starting } = harness(mode === undefined ? {} : { mode })
    cli().print({ event: 'heartbeat' }, initWith({ permission_mode: reported }), result({ status: 'SUCCESS', response: 'done' }))
    expect(await (await starting).result).toMatchObject({ stopReason: 'completed' })
  })

  it('rejects with the signal reason when cancelled while the CLI starts', async () => {
    const { cli, starting, abort } = harness()
    const reason = new Error('stop')
    abort.abort(reason)
    expect(await rejection(starting)).toBe(reason)
    expect(cli().terminations).toBeGreaterThan(0)
  })

  it('names both failures when the process range cannot be observed afterwards', async () => {
    const { cli, starting } = harness()
    cli().lose(new Error('lost'))
    cli().print(result({ status: 'ERROR' }))
    const failure = await rejection(starting)
    expect(failure).toMatchObject({ code: 'ANTIGRAVITY_RUN_FAILED', cause: { errors: [{ facts: { stage: 'initialize' } }, { facts: { stage: 'teardown' } }] } })
    expect(String(failure)).toMatch(/stage: initialize.*; subagent-antigravity: .*stage: teardown/u)
  })
})
