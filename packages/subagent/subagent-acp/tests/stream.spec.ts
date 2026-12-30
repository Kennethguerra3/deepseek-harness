import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { SubagentRun } from '@deepseek-ai/dsh-subagent'
import { spawnSubprocess } from '@deepseek-ai/dsh-subprocess-local/src/spawn.ts'
import {
  acpConfigurationFailure, acpFailureFacts, DEFAULT_DISPOSE_EOF_GRACE_MS, DEFAULT_DISPOSE_GRACE_MS, streamAcpRun,
  type AcpRunGuard, type AcpRunSpec, type AcpStreamingRun,
} from '../src/run.ts'

/**
 * The answer text of a run while the child writes it, and the closed facts a caller classifies a failure by. The child
 * is the scripted mock ACP server in a real process.
 */

const mockServer = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))

const GUARD: AcpRunGuard = {
  allowedToolKinds: ['read', 'search'], requiredConfig: {}, maxMessageBytes: 1_048_576, maxOutputLength: 1_048_576,
}

const runs: SubagentRun[] = []
afterEach(async () => { await Promise.all(runs.splice(0).map(run => run.dispose())) })

async function stream(env: Record<string, string>, spec: Partial<AcpRunSpec> = {}): Promise<AcpStreamingRun> {
  const run = await streamAcpRun(
    { prompt: [{ type: 'text', text: 'p' }], signal: new AbortController().signal },
    {
      command: process.execPath,
      args: [mockServer],
      cwd: process.cwd(),
      permission: 'reject',
      env,
      disposeEofGraceMs: DEFAULT_DISPOSE_EOF_GRACE_MS,
      disposeGraceMs: DEFAULT_DISPOSE_GRACE_MS,
      spawn: request => spawnSubprocess(request),
      ...spec,
    },
  )
  runs.push(run)
  return run
}

async function readAll(text: AsyncIterable<string>): Promise<string> {
  let all = ''
  for await (const piece of text) all += piece
  return all
}

function updates(...values: SessionUpdate[]): Record<string, string> {
  return { MOCK_UPDATES: JSON.stringify(values) }
}

const chunk = (text: string): SessionUpdate => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

describe('the answer text of a streaming run', () => {
  it('arrives before the result settles, and ends once it has', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'acp-stream-'))
    onTestFinished(() => { rmSync(folder, { recursive: true, force: true }) })
    const hold = join(folder, 'hold')
    writeFileSync(hold, '')
    const run = await stream({ ...updates(chunk('first ')), MOCK_PROMPT_HOLD: hold, MOCK_TEXT: 'second' }, { guard: GUARD })
    let settled = false
    void run.result.then(() => { settled = true })
    const reader = run.text[Symbol.asyncIterator]()
    await expect(reader.next()).resolves.toEqual({ value: 'first ', done: false })
    // The child holds its answer while the file exists, so nothing can have settled the result yet.
    expect(settled).toBe(false)
    rmSync(hold)
    let rest = ''
    for (let next = await reader.next(); next.done !== true; next = await reader.next()) rest += next.value
    expect(rest).toBe('second')
    await expect(run.result).resolves.toEqual({ output: [{ type: 'text', text: 'first second' }], stopReason: 'completed' })
  })

  it('streams a run without a guard as well', async () => {
    const run = await stream({ MOCK_TEXT: 'answer' })
    await expect(readAll(run.text)).resolves.toBe('answer')
    await expect(run.result).resolves.toMatchObject({ stopReason: 'completed' })
  })

  it('leaves out text sent before the prompt', async () => {
    const run = await stream({ MOCK_STARTUP_TEXT: 'loaded 3 skills. ', MOCK_TEXT: 'answer' }, { guard: GUARD })
    await expect(readAll(run.text)).resolves.toBe('answer')
  })

  it('stops at the report that broke the guard, whose facts reach the error sink', async () => {
    const errors: Error[] = []
    const run = await stream({
      ...updates(
        chunk('a'),
        { sessionUpdate: 'tool_call', toolCallId: 't', title: 'x', kind: 'execute', status: 'in_progress' },
        chunk('b'),
      ),
      MOCK_HANG: '1',
      MOCK_IGNORE_CANCEL: '1',
    }, { guard: GUARD, onError: (error) => { errors.push(error) } })
    await expect(readAll(run.text)).resolves.toBe('a')
    await expect(run.result).resolves.toMatchObject({ output: [{ type: 'text', text: 'a' }], stopReason: 'error' })
    expect(errors.map(acpFailureFacts)).toEqual([{ stage: 'prompt', category: 'forbidden-tool', tool: 'execute' }])
  })

  it('rejects the start as a run without streaming does', async () => {
    const failure = await stream({ MOCK_AUTH_REQUIRED: 'session' }, { guard: GUARD }).catch((error: unknown) => error)
    expect(acpFailureFacts(failure)).toEqual({ stage: 'new-session', category: 'authentication' })
  })
})

describe('the facts of a failure', () => {
  it('come from the first classified member of an aggregate', () => {
    const failure = new AggregateError([new Error('unclassified'), acpConfigurationFailure(new Error('cause'))])
    expect(acpFailureFacts(failure)).toEqual({ stage: 'initialize', category: 'configuration' })
  })

  it.each([
    ['an Error this module did not raise', new Error('other')],
    ['an aggregate without a classified member', new AggregateError([new Error('other')])],
    ['a value that is no Error', 'text'],
  ])('are absent for %s', (_case, error) => {
    expect(acpFailureFacts(error)).toBeUndefined()
  })
})
