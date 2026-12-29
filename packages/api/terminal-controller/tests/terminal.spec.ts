/** Terminal screen continuity and process ownership under real output scheduling. */
import { PassThrough } from 'node:stream'
import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessOutcome, SubprocessTerminalHandle } from '@deepseek-ai/dsh-subprocess'
import { AgentTerminalError } from '../src/agent.ts'
import type { TerminalBlockLimits } from '../src/blocks.ts'
import { BrowserTerminal } from '../src/terminal.ts'
import { inputChannel } from './input.ts'
import { TerminalFollower } from '../src/stream.ts'
import type { TerminalBlock, TerminalInput, TerminalFrame, WebTerminalId, WebTerminalInfo } from '../src/types.ts'

const info: WebTerminalInfo = { id: 'terminal-test' as WebTerminalId, title: 'bash', shell: { path: '/bin/bash', name: 'bash', args: ['-i'] }, cwd: '/workspace', cols: 80, rows: 24, state: 'running', exitCode: null, origin: 'user', control: 'user' }
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(close => close())) })

function fixture(overrides: Partial<WebTerminalInfo> = {}, blocks?: TerminalBlockLimits, scrollback = 100) {
  const output = new PassThrough()
  const outcome = Promise.withResolvers<SubprocessOutcome>()
  const handle = {
    pid: 123, output, done: outcome.promise, write: vi.fn(async () => {}), resize: vi.fn(async () => {}),
    inspectActivity: async () => ({ state: 'unknown' as const, revision: 0 }),
    inspectForeground: async (): ReturnType<SubprocessTerminalHandle['inspectForeground']> => undefined, signalForeground: async () => 123,
    terminate: vi.fn(async () => { output.end(); outcome.resolve({ exitCode: 0, signal: null }) }),
  }
  const checked: SubprocessTerminalHandle = handle
  const terminal = new BrowserTerminal(checked, { ...info, ...overrides }, scrollback, 100_000, undefined, blocks)
  cleanups.push(() => terminal.close())
  return { terminal, output, outcome, handle }
}

async function attach(terminal: BrowserTerminal) {
  const controller = new AbortController()
  const input = inputChannel<TerminalInput>()
  const frames = terminal.attach(input.source, { maxInputBytes: 1000, maxCols: 200, maxRows: 100 }, controller.signal)
  const iterator = frames[Symbol.asyncIterator]()
  const baseline = await readFrame(iterator)
  cleanups.push(async () => { controller.abort(); await iterator.return?.() })
  return { controller, iterator, baseline, input }
}

describe('BrowserTerminal', () => {
  it('restores the screen after detach without re-executing the shell or replaying duplicate output', async () => {
    const { terminal, output, handle } = fixture()
    const first = await attach(terminal)
    expect(first.baseline).toMatchObject({ type: 'snapshot', sequence: 0 })
    output.write(Buffer.from('hello\r\n'))
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'output', sequence: 1, data: 'hello\r\n' })
    first.controller.abort()
    await first.iterator.return?.()
    expect(handle.terminate).not.toHaveBeenCalled()
    output.write(Buffer.from('world'))
    await expect.poll(() => terminal.info.state).toBe('running')
    const second = await attach(terminal)
    // The baseline and its output queue share the same ordered screen write queue.
    const frames = [second.baseline]
    if (second.baseline.type === 'snapshot' && !second.baseline.screen.includes('world')) frames.push(await readFrame(second.iterator))
    expect(JSON.stringify(frames)).toContain('world')
    expect(JSON.stringify(frames)).toContain('hello')
    expect(handle.terminate).not.toHaveBeenCalled()
  })

  it('keeps exit facts and screen until explicit cleanup and never starts a replacement process', async () => {
    const { terminal, output, outcome, handle } = fixture()
    const first = await attach(terminal)
    output.end('done')
    outcome.resolve({ exitCode: 7, signal: null })
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'output', data: 'done' })
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'state', info: { state: 'exited', exitCode: 7 } })
    expect(handle.terminate).not.toHaveBeenCalled()
    const second = await attach(terminal)
    expect(second.baseline).toMatchObject({ type: 'snapshot', info: { state: 'exited', exitCode: 7 } })
    await terminal.close()
    expect(handle.terminate).toHaveBeenCalledOnce()
  })

  it('drains final output and exit state before closing followers', async () => {
    const { terminal, handle, output, outcome } = fixture()
    const first = await attach(terminal)
    vi.mocked(handle.terminate).mockImplementationOnce(async () => {
      output.end('FINAL OUTPUT\r\n')
      outcome.resolve({ exitCode: 0, signal: null })
    })
    await terminal.close()
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'output', data: 'FINAL OUTPUT\r\n' })
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'state', info: { state: 'exited' } })
    expect((await first.iterator.next()).done).toBe(true)
  })

  it.each([new Error('process wait failed'), 'remote process wait failed'])('publishes a failed process outcome and retains its recovery screen: %s', async (failure) => {
    const { terminal, output, outcome } = fixture()
    const first = await attach(terminal)
    output.end('last output')
    outcome.reject(failure)
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'output', data: 'last output' })
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'state', info: { state: 'failed', error: failure instanceof Error ? failure.message : failure } })
    const second = await attach(terminal)
    expect(second.baseline).toMatchObject({ type: 'snapshot', screen: 'last output', info: { state: 'failed' } })
  })

  it('publishes output-stream failure even when the process wait succeeds', async () => {
    const { terminal, output, outcome } = fixture()
    const first = await attach(terminal)
    output.destroy(new Error('output transport failed'))
    outcome.resolve({ exitCode: 0, signal: null })
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'state', info: { state: 'failed', error: 'output transport failed' } })
  })

  it('flushes incomplete UTF-8 at EOF before publishing the process exit', async () => {
    const { terminal, output, outcome } = fixture()
    const first = await attach(terminal)
    output.end(Buffer.from([0xe7, 0xbb]))
    outcome.resolve({ exitCode: 0, signal: null })
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'output', data: '�' })
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'state', info: { state: 'exited' } })
  })

  it('preserves a leading UTF-8 BOM in the terminal output stream', async () => {
    const { terminal, output } = fixture()
    const first = await attach(terminal)
    output.write(Buffer.from('\uFEFF终端'))
    expect(await readFrame(first.iterator)).toMatchObject({ type: 'output', data: '\uFEFF终端' })
  })

  it('shares concurrent close attempts and permits retry after termination fails', async () => {
    const { terminal, handle } = fixture()
    const view = await attach(terminal)
    handle.terminate.mockRejectedValueOnce(new Error('process range remains alive'))
    const first = terminal.close()
    expect(terminal.close()).toBe(first)
    await expect(first).rejects.toThrow('remains alive')
    view.input.push({ type: 'write', sequence: 1, data: 'retry cleanup next' })
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'ack', sequence: 1 })
    await terminal.close()
    expect(handle.terminate).toHaveBeenCalledTimes(2)
  })

  it('reports overflow rather than silently discarding output', async () => {
    const follower = new TerminalFollower(64)
    follower.push({ type: 'output', sequence: 1, data: 'x'.repeat(128) })
    await expect(follower.read(new AbortController().signal)[Symbol.asyncIterator]().next()).rejects.toThrow('buffer')
  })
})

async function readFrame(iterator: AsyncIterator<TerminalFrame>): Promise<TerminalFrame> {
  const result = await iterator.next()
  if (result.done === true) throw new Error('Terminal stream ended before its expected frame')
  return result.value
}

it('refuses retention before allocation commit and disposes an uncommitted screen directly', async () => {
  const { terminal, handle } = fixture()
  expect(() => terminal.retain(new AbortController().signal)).toThrow('not been committed')
  await terminal.dispose()
  expect(handle.terminate).toHaveBeenCalledOnce()
})

it('preserves split UTF-8 and gives input control only to the newest attachment', async () => {
  const { terminal, output, handle } = fixture()
  const first = await attach(terminal)
  const encoded = Buffer.from('终端')
  output.write(encoded.subarray(0, 2))
  await expect.poll(() => output.readableLength).toBe(0)
  output.write(encoded.subarray(2))
  expect(await readFrame(first.iterator)).toMatchObject({ type: 'output', data: '终端' })
  const second = await attach(terminal)
  expect(second.baseline).toMatchObject({ writable: true })
  expect(await readFrame(first.iterator)).toMatchObject({ type: 'state', writable: false })
  first.input.push({ type: 'write', sequence: 1, data: 'refused' })
  expect(await readFrame(first.iterator)).toEqual({ type: 'ack', sequence: 1, refusal: 'read-only' })
  second.input.push({ type: 'write', sequence: 1, data: '\t' })
  expect(await readFrame(second.iterator)).toEqual({ type: 'ack', sequence: 1 })
  expect(handle.write).toHaveBeenCalledExactlyOnceWith('\t')
  first.controller.abort()
  await first.iterator.return?.()
  second.input.push({ type: 'resize', sequence: 2, cols: 100, rows: 30 })
  expect(await readFrame(second.iterator)).toMatchObject({ type: 'state', writable: true, info: { cols: 100, rows: 30 } })
  expect(await readFrame(second.iterator)).toEqual({ type: 'ack', sequence: 2 })
  expect(handle.resize).toHaveBeenCalledWith(100, 30)
})

it('acknowledges provider acceptance in order and joins in-flight input on detach', async () => {
  const { terminal, handle } = fixture()
  const view = await attach(terminal)
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  handle.write.mockImplementationOnce(async () => { entered.resolve(undefined); await release.promise })
  cleanups.push(async () => { release.resolve(undefined) })
  view.input.push({ type: 'write', sequence: 1, data: 'accepted' })
  view.input.push({ type: 'write', sequence: 2, data: 'cancelled' })
  view.input.push({ type: 'resize', sequence: 3, cols: 100, rows: 30 })
  await entered.promise
  expect(handle.write).toHaveBeenCalledOnce()
  expect(handle.resize).not.toHaveBeenCalled()
  view.controller.abort()
  let detached = false
  const closing = view.iterator.return?.().then(() => { detached = true })
  await Promise.resolve()
  expect(detached).toBe(false)
  release.resolve(undefined)
  await closing
  expect(handle.write).toHaveBeenCalledExactlyOnceWith('accepted')
  expect(handle.resize).not.toHaveBeenCalled()
  expect(handle.terminate).not.toHaveBeenCalled()
})

it('half-closes input while continuing to publish output and exit state', async () => {
  const { terminal, output, outcome } = fixture()
  const view = await attach(terminal)
  view.input.push({ type: 'write', sequence: 1, data: 'exit\r' })
  view.input.end()
  expect(await readFrame(view.iterator)).toEqual({ type: 'ack', sequence: 1 })
  output.end('last output')
  outcome.resolve({ exitCode: 3, signal: null })
  expect(await readFrame(view.iterator)).toMatchObject({ type: 'output', data: 'last output' })
  expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', writable: false, info: { exitCode: 3 } })
})

it.each([
  { type: 'write', sequence: 2, data: 'gap' },
  { type: 'write', sequence: 1, data: '界'.repeat(334) },
  { type: 'resize', sequence: 1, cols: 201, rows: 24 },
  { type: 'resize', sequence: 1, cols: 80, rows: 0 },
  { type: 'resize', sequence: 1, cols: 1.5, rows: 24 },
] satisfies TerminalInput[])('rejects invalid input before executing it: %j', async (command) => {
  const { terminal, handle } = fixture()
  const view = await attach(terminal)
  view.input.push(command)
  await expect(view.iterator.next()).rejects.toThrow()
  expect(handle.write).not.toHaveBeenCalled()
  expect(handle.resize).not.toHaveBeenCalled()
  expect(handle.terminate).not.toHaveBeenCalled()
})

it.each(['write', 'resize'] as const)('fails the attachment on a provider %s error and permits fresh attachment recovery', async (operation) => {
  const { terminal, handle } = fixture()
  const first = await attach(terminal)
  handle[operation].mockRejectedValueOnce(new Error('provider failed'))
  first.input.push(operation === 'write' ? { type: 'write', sequence: 1, data: 'failed' } : { type: 'resize', sequence: 1, cols: 90, rows: 25 })
  await expect(first.iterator.next()).rejects.toThrow('provider failed')
  expect(terminal.info).toMatchObject({ cols: 80, rows: 24 })
  const second = await attach(terminal)
  second.input.push({ type: 'write', sequence: 1, data: 'fresh' })
  expect(await readFrame(second.iterator)).toEqual({ type: 'ack', sequence: 1 })
  expect(handle.write).toHaveBeenLastCalledWith('fresh')
})

it.each(['write', 'resize'] as const)('preserves final output when an in-flight %s is refused during process exit', async (operation) => {
  const { terminal, handle, output, outcome } = fixture()
  const view = await attach(terminal)
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  cleanups.push(async () => { release.resolve(undefined) })
  handle[operation].mockImplementationOnce(async () => { entered.resolve(undefined); await release.promise })
  view.input.push(operation === 'write' ? { type: 'write', sequence: 1, data: 'late' } : { type: 'resize', sequence: 1, cols: 90, rows: 25 })
  await entered.promise
  outcome.resolve({ exitCode: 7, signal: null })
  output.end('FINAL OUTPUT')
  release.reject(new Error('terminal process has exited'))
  const frames = [await readFrame(view.iterator), await readFrame(view.iterator), await readFrame(view.iterator)]
  expect(frames).toEqual(expect.arrayContaining([
    { type: 'ack', sequence: 1, refusal: 'not-running' },
    expect.objectContaining({ type: 'output', data: 'FINAL OUTPUT' }),
  ]))
  expect(frames.find(frame => frame.type === 'state')).toMatchObject({ writable: false, info: { state: 'exited', exitCode: 7 } })
})

it('refuses queued input once the process completes while output is still draining', async () => {
  const { terminal, handle, output, outcome } = fixture()
  const view = await attach(terminal)
  outcome.resolve({ exitCode: 0, signal: null })
  await outcome.promise
  expect(terminal.info.state).toBe('running')
  view.input.push({ type: 'write', sequence: 1, data: 'late' })
  expect(await readFrame(view.iterator)).toEqual({ type: 'ack', sequence: 1, refusal: 'not-running' })
  expect(handle.write).not.toHaveBeenCalled()
  output.end('FINAL OUTPUT')
  expect(await readFrame(view.iterator)).toMatchObject({ type: 'output', data: 'FINAL OUTPUT' })
  expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', writable: false, info: { state: 'exited' } })
})

it('refuses input after exit without ending the screen attachment', async () => {
  const { terminal, output, outcome, handle } = fixture()
  const view = await attach(terminal)
  output.end()
  outcome.resolve({ exitCode: 0, signal: null })
  expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', writable: false })
  view.input.push({ type: 'write', sequence: 1, data: 'late' })
  expect(await readFrame(view.iterator)).toEqual({ type: 'ack', sequence: 1, refusal: 'not-running' })
  terminal.rename('finished')
  expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { title: 'finished' } })
  expect(handle.write).not.toHaveBeenCalled()
})

it('does not grant input to an attachment cancelled before its screen baseline', async () => {
  const { terminal } = fixture()
  const input = inputChannel<TerminalInput>()
  const abort = new AbortController()
  abort.abort(new Error('already detached'))
  await expect(terminal.attach(input.source, { maxInputBytes: 1000, maxCols: 200, maxRows: 100 }, abort.signal)[Symbol.asyncIterator]().next()).rejects.toThrow('already detached')
})

it('reports a non-Error provider input rejection through the attachment', async () => {
  const { terminal, handle } = fixture()
  const view = await attach(terminal)
  handle.write.mockRejectedValueOnce('remote input failed')
  view.input.push({ type: 'write', sequence: 1, data: 'input' })
  await expect(view.iterator.next()).rejects.toThrow('remote input failed')
})

it('preserves the current controller when a queued attachment is cancelled during an input write', async () => {
  const { terminal, handle } = fixture()
  const first = await attach(terminal)
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  cleanups.push(async () => { release.resolve(undefined) })
  handle.write.mockImplementationOnce(async () => { entered.resolve(undefined); await release.promise })
  first.input.push({ type: 'write', sequence: 1, data: 'first' })
  await entered.promise
  const abort = new AbortController()
  const input = inputChannel<TerminalInput>()
  const iterator = terminal.attach(input.source, { maxInputBytes: 1000, maxCols: 200, maxRows: 100 }, abort.signal)[Symbol.asyncIterator]()
  cleanups.push(async () => { abort.abort(); await iterator.return?.() })
  const failed = expect(iterator.next()).rejects.toThrow('cancelled while queued')
  abort.abort(new Error('cancelled while queued'))
  release.resolve(undefined)
  await failed
  expect(await readFrame(first.iterator)).toEqual({ type: 'ack', sequence: 1 })
  terminal.rename('retained control')
  expect(await readFrame(first.iterator)).toMatchObject({ type: 'state', writable: true })
  first.input.push({ type: 'write', sequence: 2, data: 'still writable' })
  expect(await readFrame(first.iterator)).toEqual({ type: 'ack', sequence: 2 })
  expect(handle.write).toHaveBeenLastCalledWith('still writable')
})

describe('agent access', () => {
  const agentInfo = { origin: 'agent', control: 'agent', sandboxMode: 'workspace-write' } as const

  it('passes control to the person on typed input and not on terminal-protocol replies', async () => {
    const { terminal, handle } = fixture(agentInfo)
    const view = await attach(terminal)
    view.input.push({ type: 'write', sequence: 1, data: '\x1b[?1;2c' })
    expect(await readFrame(view.iterator)).toEqual({ type: 'ack', sequence: 1 })
    expect(terminal.info.control).toBe('agent')
    view.input.push({ type: 'write', sequence: 2, data: 'ls\r', typed: true })
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { control: 'user', origin: 'agent' } })
    expect(await readFrame(view.iterator)).toEqual({ type: 'ack', sequence: 2 })
    expect(handle.write.mock.calls).toEqual([['\x1b[?1;2c'], ['ls\r']])
    await expect(terminal.agentWrite('pwd\r')).rejects.toMatchObject({ code: 'user-control' })
    await expect(terminal.agentSignal('SIGINT')).rejects.toBeInstanceOf(AgentTerminalError)
    expect(handle.write).toHaveBeenCalledTimes(2)
  })

  it('writes and signals for the agent only while it controls a running terminal', async () => {
    const { terminal, output, outcome, handle } = fixture(agentInfo)
    const signal = vi.spyOn(handle, 'signalForeground')
    await terminal.agentWrite('echo ready\r')
    expect(handle.write).toHaveBeenCalledExactlyOnceWith('echo ready\r')
    expect(await terminal.agentSignal('SIGINT')).toBe(123)
    expect(signal).toHaveBeenCalledExactlyOnceWith('SIGINT')
    output.end()
    outcome.resolve({ exitCode: 0, signal: null })
    await expect.poll(() => terminal.info.state).toBe('exited')
    await expect(terminal.agentWrite('late\r')).rejects.toMatchObject({ code: 'not-running' })
  })

  it('refuses agent input for terminals the person created', async () => {
    const { terminal, handle } = fixture()
    await expect(terminal.agentWrite('ls\r')).rejects.toMatchObject({ code: 'user-control' })
    expect(handle.write).not.toHaveBeenCalled()
  })

  it('returns control to the agent on hand-back at the shell prompt, and the person takes over again by typing', async () => {
    const { terminal, handle } = fixture(agentInfo)
    vi.spyOn(handle, 'inspectForeground').mockResolvedValue({ processGroupId: handle.pid, inputWaiting: false })
    const view = await attach(terminal)
    view.input.push({ type: 'write', sequence: 1, data: '482913\r', typed: true })
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { control: 'user' } })
    expect(await readFrame(view.iterator)).toEqual({ type: 'ack', sequence: 1 })
    expect(await terminal.handBack(false)).toBe('returned')
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { control: 'agent', origin: 'agent' } })
    await terminal.agentWrite('pwd\r')
    expect(handle.write.mock.calls).toEqual([['482913\r'], ['pwd\r']])
    view.input.push({ type: 'write', sequence: 2, data: 'x', typed: true })
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { control: 'user' } })
    await expect(terminal.agentWrite('late\r')).rejects.toMatchObject({ code: 'user-control' })
  })

  it('asks for confirmation before hand-back unless the shell is known to own the foreground', async () => {
    const { terminal, handle } = fixture({ ...agentInfo, control: 'user' })
    const inspect = vi.spyOn(handle, 'inspectForeground')
    inspect.mockResolvedValueOnce({ processGroupId: 77, inputWaiting: true })
    expect(await terminal.handBack(false)).toBe('needs-confirmation')
    inspect.mockResolvedValueOnce(undefined)
    expect(await terminal.handBack(false)).toBe('needs-confirmation')
    inspect.mockRejectedValueOnce(new Error('ps failed'))
    expect(await terminal.handBack(false)).toBe('needs-confirmation')
    expect(terminal.info.control).toBe('user')
    const revision = terminal.revision
    expect(await terminal.handBack(true)).toBe('returned')
    expect(inspect).toHaveBeenCalledTimes(3)
    expect(terminal.info.control).toBe('agent')
    expect(terminal.revision).toBe(revision + 1)
    expect(await terminal.handBack(false)).toBe('returned')
    expect(terminal.revision).toBe(revision + 1)
  })

  it('cannot hand back a terminal the person opened, one its agent released, or one that ended', async () => {
    expect(await fixture().terminal.handBack(true)).toBe('unavailable')

    const released = fixture(agentInfo)
    released.terminal.agentRelease()
    expect(released.terminal.info).toMatchObject({ origin: 'agent', control: 'user', agentReleased: true })
    const revision = released.terminal.revision
    released.terminal.agentRelease()
    expect(released.terminal.revision).toBe(revision)
    expect(await released.terminal.handBack(true)).toBe('unavailable')
    await expect(released.terminal.agentWrite('ls\r')).rejects.toMatchObject({ code: 'user-control' })
    expect(released.handle.terminate).not.toHaveBeenCalled()

    const ended = fixture({ ...agentInfo, control: 'user' })
    ended.output.end()
    ended.outcome.resolve({ exitCode: 0, signal: null })
    await expect.poll(() => ended.terminal.info.state).toBe('exited')
    expect(await ended.terminal.handBack(true)).toBe('unavailable')
    expect(ended.terminal.info.control).toBe('user')
  })

  it('renders pages and marked output once draining applies queued output', async () => {
    const { terminal, output } = fixture(agentInfo)
    output.write(Buffer.from('$ earlier\r\n'))
    await expect.poll(() => terminal.revision).toBeGreaterThan(0)
    await terminal.drain()
    const mark = terminal.markScreen()
    output.write(Buffer.from('$ make\r\nprogress 10%\rprogress 100%\r\n$ '))
    await expect.poll(() => terminal.revision).toBeGreaterThan(1)
    await terminal.drain()
    expect(mark.lines().lines).toEqual(['$ make', 'progress 100%', '$'])
    expect(terminal.readScreen({ offset: 0, count: 2, maxBytes: 1000 })).toEqual({ text: 'progress 100%\n$', totalLines: 4, lineBegin: 0, lineEnd: 2, truncated: false })
    mark.dispose()
  })

  it('marks the start of a wrapped cursor line and reports the process id', async () => {
    const { terminal, output } = fixture({ ...agentInfo, cols: 10 })
    output.write(Buffer.from('$ 0123456789abcdefghij'))
    await expect.poll(() => terminal.revision).toBeGreaterThan(0)
    await terminal.drain()
    const mark = terminal.markScreen()
    output.write(Buffer.from('\r\nok\r\n$ '))
    await expect.poll(() => mark.lines().lines).toEqual(['$ 0123456789abcdefghij', 'ok', '$'])
    expect(terminal.pid).toBe(123)
  })

  it('renders the whole alternate screen after the application switches buffers', async () => {
    const { terminal, output } = fixture(agentInfo)
    output.write(Buffer.from('$ vim notes\r\n'))
    await expect.poll(() => terminal.revision).toBeGreaterThan(0)
    const mark = terminal.markScreen()
    output.write(Buffer.from('\x1b[?1049h\x1b[Hediting notes'))
    await expect.poll(() => mark.lines()).toEqual({ lines: ['editing notes'], truncated: false })
  })

  it('reports foreground process facts without taking control', async () => {
    const { terminal, handle } = fixture()
    vi.spyOn(handle, 'inspectForeground').mockResolvedValue({ processGroupId: 77, inputWaiting: true })
    expect(await terminal.inspectForeground()).toEqual({ processGroupId: 77, inputWaiting: true })
    expect(terminal.info.control).toBe('user')
  })

  it('reports a mark trimmed out of scrollback as truncated', async () => {
    const { terminal, output } = fixture(agentInfo)
    const mark = terminal.markScreen()
    output.write(Buffer.from(Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\r\n')))
    await expect.poll(() => mark.lines().truncated).toBe(true)
    await terminal.drain()
    expect(mark.lines().lines.at(-1)).toBe('line 199')
  })

  it('wakes revision waiters on output and state changes and honors cancellation', async () => {
    const { terminal, output } = fixture(agentInfo)
    const start = terminal.revision
    const waiting = terminal.changed(start, new AbortController().signal)
    output.write(Buffer.from('x'))
    expect(await waiting).toBeGreaterThan(start)
    const renamed = terminal.changed(terminal.revision, new AbortController().signal)
    terminal.rename('build')
    expect(await renamed).toBe(terminal.revision)
    const abort = new AbortController()
    const cancelled = terminal.changed(terminal.revision, abort.signal)
    abort.abort(new Error('stop waiting'))
    await expect(cancelled).rejects.toThrow('stop waiting')
  })

  it('refuses screen reads after the screen is released', async () => {
    const { terminal } = fixture(agentInfo)
    const mark = terminal.markScreen()
    await terminal.close()
    await terminal.drain()
    expect(() => terminal.readScreen({ offset: 0, count: 10, maxBytes: 100 })).toThrow(expect.objectContaining({ code: 'unavailable' }))
    expect(() => terminal.markScreen()).toThrow(expect.objectContaining({ code: 'unavailable' }))
    expect(() => mark.lines()).toThrow(expect.objectContaining({ code: 'unavailable' }))
  })
})

describe('command blocks', () => {
  const osc = (body: string): string => `\x1b]${body}\x07`
  const A = osc('133;A')
  const B = osc('133;B')
  const C = osc('133;C')
  const D = (code: string): string => osc(`133;D;${code}`)
  const run = (command: string, out: string): string => `${A}$ ${B}${command}\r\n${C}${out}${D('0')}`
  const limits: TerminalBlockLimits = { maxBlocks: 50, maxCommandBytes: 100 }

  /** A client stand-in: replays frames into its own emulator and checks each changed block right after its frame. */
  class ClientReplay {
    readonly screen: Terminal
    checked = 0
    constructor(cols: number, rows: number, scrollback: number) {
      this.screen = new Terminal({ cols, rows, scrollback, allowProposedApi: true })
      cleanups.push(async () => { this.screen.dispose() })
    }

    async apply(frame: TerminalFrame): Promise<void> {
      if (frame.type === 'snapshot') {
        this.screen.reset()
        await this.write(frame.screen)
      } else if (frame.type === 'output') await this.write(frame.data)
      else return
      for (const block of frame.blocks?.changed ?? []) this.check(block)
    }

    private check(block: TerminalBlock): void {
      const position = block.position
      if (position === undefined) return
      expect(this.row(position.prompt)).toBe(`$ cmd ${block.sequence}`)
      if (position.end !== undefined && position.end > position.output) expect(this.row(position.output)).toBe(`out ${block.sequence}`)
      this.checked++
    }

    private row(row: number): string | undefined {
      return this.screen.buffer.normal.getLine(row)?.translateToString(true)
    }

    private write(data: string): Promise<void> {
      return new Promise((resolve) => { this.screen.write(data, resolve) })
    }
  }

  async function replayUntil(iterator: AsyncIterator<TerminalFrame>, client: ClientReplay, text: string): Promise<TerminalFrame[]> {
    const frames: TerminalFrame[] = []
    let seen = ''
    while (!seen.includes(text)) {
      const frame = await readFrame(iterator)
      frames.push(frame)
      if (frame.type === 'output') seen += frame.data
      await client.apply(frame)
    }
    return frames
  }

  it('keeps block rows equal between the Host screen and replaying clients through trimmed scrollback and clear', async () => {
    const { terminal, output } = fixture({ cols: 30, rows: 5 }, limits, 10)
    const live = await attach(terminal)
    const client = new ClientReplay(30, 5, 10)
    await client.apply(live.baseline)
    // One command per frame checks every block right after the frame that finished it, before and after trimming.
    for (let index = 1; index <= 30; index++) {
      output.write(run(`cmd ${index}`, `out ${index}\r\n`))
      await replayUntil(live.iterator, client, `out ${index}`)
    }
    output.write(`${A}$ ${B}cmd 31`)
    await replayUntil(live.iterator, client, 'cmd 31')
    expect(client.checked).toBeGreaterThanOrEqual(30)

    const reconnected = await attach(terminal)
    expect(reconnected.baseline).toMatchObject({ type: 'snapshot', blocks: { oldest: 1 } })
    const fresh = new ClientReplay(30, 5, 10)
    await fresh.apply(reconnected.baseline)
    expect(reconnected.baseline.type === 'snapshot' ? reconnected.baseline.blocks?.changed.length : 0).toBe(30)
    expect(fresh.checked).toBeGreaterThan(0)
    expect(fresh.checked).toBeLessThan(30)

    output.write(`\r\n${C}\x1b[H\x1b[2J\x1b[3J${D('0')}${run('cmd 32', 'out 32\r\n')}${A}$ ${B}cmd 33`)
    const cleared = await replayUntil(reconnected.iterator, fresh, 'cmd 33')
    const latest = new Map<number, TerminalBlock>()
    for (const frame of cleared) if (frame.type === 'output') for (const block of frame.blocks?.changed ?? []) latest.set(block.sequence, block)
    expect([...latest.values()].filter(block => block.position !== undefined).map(block => block.sequence)).toEqual([32])
    expect(latest.get(30)).toMatchObject({ sequence: 30, outcome: { exitCode: 0 } })
    expect(latest.get(30)?.position).toBeUndefined()
  })

  it('sends the block left running by an ended process in an empty output frame before the exit state', async () => {
    const { terminal, output, outcome } = fixture({}, limits)
    const view = await attach(terminal)
    expect(view.baseline).toMatchObject({ type: 'snapshot', blocks: { changed: [], oldest: 1 } })
    output.write(`${A}$ ${B}sleep 9\r\n${C}`)
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'output', blocks: { changed: [{ sequence: 1, command: { text: 'sleep 9' } }] } })
    output.end()
    outcome.resolve({ exitCode: 0, signal: null })
    const ended = await readFrame(view.iterator)
    expect(ended).toMatchObject({ type: 'output', sequence: 2, data: '', blocks: { changed: [{ sequence: 1 }] } })
    const endedBlock = ended.type === 'output' ? ended.blocks?.changed[0] : undefined
    expect(typeof endedBlock?.outcome?.endedAt).toBe('number')
    expect(endedBlock?.outcome?.exitCode).toBeUndefined()
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { state: 'exited' } })
    expect(terminal.blockText(1, 'command', 100)).toMatchObject({ text: 'sleep 9' })
    await terminal.close()
    expect(() => terminal.blockText(1, 'command', 100)).toThrow(expect.objectContaining({ code: 'unavailable' }))
  })

  it('sends no extra frame at exit when no block is running', async () => {
    const { terminal, output, outcome } = fixture({}, limits)
    const view = await attach(terminal)
    output.end(run('ls', 'a\r\n'))
    outcome.resolve({ exitCode: 0, signal: null })
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'output', sequence: 1 })
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { state: 'exited' } })
    expect(terminal.blockText(1, 'output', 100)).toMatchObject({ text: 'a' })
  })

  it('leaves frames unchanged and reads no block text without shell integration', async () => {
    const { terminal, output, outcome } = fixture()
    const view = await attach(terminal)
    expect(Object.keys(view.baseline)).toEqual(['type', 'sequence', 'screen', 'info', 'writable'])
    const data = run('ls', 'a\r\n')
    output.end(data)
    outcome.resolve({ exitCode: 0, signal: null })
    expect(await readFrame(view.iterator)).toEqual({ type: 'output', sequence: 1, data })
    expect(await readFrame(view.iterator)).toMatchObject({ type: 'state', info: { state: 'exited' } })
    expect(terminal.blockText(1, 'output', 100)).toBeUndefined()
  })

  it('bounds queued frame bytes including their blocks', async () => {
    const follower = new TerminalFollower(256)
    const block: TerminalBlock = { sequence: 1, startedAt: 0, command: { text: 'x'.repeat(300), truncated: false } }
    follower.push({ type: 'output', sequence: 1, data: 'ok', blocks: { changed: [block], oldest: 1 } })
    await expect(follower.read(new AbortController().signal)[Symbol.asyncIterator]().next()).rejects.toThrow('buffer')
  })
})
