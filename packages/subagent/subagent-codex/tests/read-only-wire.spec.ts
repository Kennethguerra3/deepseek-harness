import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { codexFailureFacts } from '../src/run.ts'
import { CodexAppServerWire, type CodexWireMode } from '../src/wire.ts'

/**
 * The wire's `read-only` mode and its answer-text observer, driven frame by frame: what `thread/start` asks for and
 * must confirm, which requests and items end a run, and which agent-message text reaches the observer. The model
 * route's tests run the same paths through a scripted process; these pin the ordering cases a process cannot time.
 */

type Frame = Record<string, unknown>

const CONFIRMED = { type: 'readOnly', access: { type: 'fullAccess' }, networkAccess: false }

/** The app-server side of one wire. */
class Peer {
  private buffer = ''
  private readonly frames: Frame[] = []
  private arrived = Promise.withResolvers<undefined>()

  constructor(fromWire: PassThrough, private readonly toWire: PassThrough) {
    fromWire.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString()
      let newline = this.buffer.indexOf('\n')
      while (newline >= 0) {
        this.frames.push(JSON.parse(this.buffer.slice(0, newline)) as Frame)
        this.buffer = this.buffer.slice(newline + 1)
        newline = this.buffer.indexOf('\n')
      }
      this.arrived.resolve(undefined)
      this.arrived = Promise.withResolvers<undefined>()
    })
  }

  async take(predicate: (frame: Frame) => boolean): Promise<Frame> {
    for (;;) {
      const index = this.frames.findIndex(predicate)
      if (index >= 0) return this.frames.splice(index, 1)[0]!
      await this.arrived.promise
    }
  }

  send(frame: Frame): void {
    this.toWire.write(`${JSON.stringify(frame)}\n`)
  }

  notify(method: string, params: Frame, turnId = 'turn-1', threadId = 'thread-1'): void {
    this.send({ method, params: { threadId, turnId, ...params } })
  }
}

interface Harness {
  readonly wire: CodexAppServerWire
  readonly peer: Peer
  readonly answer: string[]
  /** Settles when the observer receives its first piece of text, which happens only once the turn id is known. */
  readonly answered: Promise<undefined>
}

async function started(mode: CodexWireMode, observe: boolean, sandbox: unknown = CONFIRMED): Promise<Harness & {
  readonly threadStart: Frame
}> {
  const fromWire = new PassThrough()
  const toWire = new PassThrough()
  const answer: string[] = []
  const answered = Promise.withResolvers<undefined>()
  const sink = (text: string) => {
    answer.push(text)
    answered.resolve(undefined)
  }
  const wire = new CodexAppServerWire(toWire, fromWire, mode, undefined, observe ? sink : undefined)
  const peer = new Peer(fromWire, toWire)
  wire.start()
  const signal = new AbortController().signal
  const initializing = wire.initialize(signal)
  peer.send({ id: (await peer.take(frame => frame.method === 'initialize')).id, result: {} })
  await initializing
  const starting = wire.startThread('/work', signal)
  const threadStart = await peer.take(frame => frame.method === 'thread/start')
  peer.send({ id: threadStart.id, result: { thread: { id: 'thread-1', ephemeral: true }, approvalPolicy: 'never', sandbox } })
  await starting
  return { wire, peer, answer, answered: answered.promise, threadStart }
}

/** Start the turn; `beforeAnswer` sends frames before the `turn/start` response. */
async function turn(harness: Harness, beforeAnswer: (peer: Peer) => void = () => {}) {
  const running = harness.wire.runTurn(['task'], new AbortController().signal)
  const turnStart = await harness.peer.take(frame => frame.method === 'turn/start')
  beforeAnswer(harness.peer)
  harness.peer.send({ id: turnStart.id, result: { turn: { id: 'turn-1' } } })
  return running
}

function complete(peer: Peer): void {
  peer.notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', error: null } })
}

function message(peer: Peer, id: string, phase: string | null, deltas: readonly string[], text = deltas.join('')): void {
  peer.notify('item/started', { item: { type: 'agentMessage', id, text: '', phase } })
  for (const delta of deltas) peer.notify('item/agentMessage/delta', { itemId: id, delta })
  peer.notify('item/completed', { item: { type: 'agentMessage', id, text, phase } })
}

describe('thread/start in read-only mode', () => {
  it('asks for the read-only sandbox and the never policy, and accepts a confirmation without network', async () => {
    const { wire, threadStart } = await started('read-only', false)
    expect(threadStart.params).toEqual({ cwd: '/work', ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' })
    expect(wire.readOnlyBreach()).toBeUndefined()
  })

  it.each([
    ['another sandbox', { ...CONFIRMED, type: 'workspaceWrite' }],
    ['network access', { ...CONFIRMED, networkAccess: true }],
    ['enabled network access', { ...CONFIRMED, networkAccess: 'enabled' }],
    ['no sandbox', null],
  ])('rejects a response with %s before any turn starts', async (_case, sandbox) => {
    await expect(started('read-only', false, sandbox)).rejects.toThrow(
      'subagent-codex: app-server did not confirm the read-only sandbox and approval policy',
    )
  })

  it('needs no confirmation in a Profile mode', async () => {
    const { wire } = await started('never', false, null)
    expect(wire.readOnlyBreach()).toBeUndefined()
  })
})

describe('a read-only turn', () => {
  it('declines an approval that arrives before turn/start is answered, and fails the turn start', async () => {
    const harness = await started('read-only', true)
    const running = turn(harness, (peer) => {
      peer.send({ id: 'approval-1', method: 'item/fileChange/requestApproval', params: { threadId: 'thread-1', turnId: 'turn-1' } })
    })
    await expect(running).rejects.toThrow('the read-only run ended after a breach of its mode: approval-request')
    expect(await harness.peer.take(frame => frame.id === 'approval-1')).toMatchObject({ result: { decision: 'decline' } })
    expect(harness.wire.collectFailure()).toEqual({ stage: 'turn-start', category: 'read-only', breach: 'approval-request' })
  })

  it('keeps the first breach and drops the answer text that follows it', async () => {
    const harness = await started('read-only', true)
    const running = turn(harness)
    message(harness.peer, 'answer-1', 'final_answer', ['before'])
    harness.peer.notify('item/started', { item: { type: 'webSearch', id: 'search-1' } })
    harness.peer.notify('item/completed', { item: { type: 'fileChange', id: 'change-1', status: 'declined' } })
    message(harness.peer, 'answer-2', 'final_answer', ['after'])
    await expect(running).rejects.toThrow('breach of its mode: web-search')
    expect(harness.wire.readOnlyBreach()).toBe('web-search')
    expect(harness.wire.collectFailure()).toEqual({ stage: 'turn', category: 'read-only', breach: 'web-search' })
    expect(harness.answer).toEqual(['before'])
  })

  it('allows commands, which run inside the sandbox', async () => {
    const harness = await started('read-only', false)
    const running = turn(harness)
    harness.peer.notify('item/started', { item: { type: 'commandExecution', id: 'cmd-1' } })
    message(harness.peer, 'answer-1', 'final_answer', [], 'listed')
    complete(harness.peer)
    await expect(running).resolves.toEqual({ output: [{ type: 'text', text: 'listed' }], stopReason: 'completed' })
  })
})

describe('the answer-text observer', () => {
  it('receives text of the current turn that arrived before turn/start was answered', async () => {
    const harness = await started('never', true)
    const running = turn(harness, (peer) => { message(peer, 'answer-1', null, ['ear', 'ly']) })
    complete(harness.peer)
    await expect(running).resolves.toMatchObject({ stopReason: 'completed' })
    expect(harness.answer).toEqual(['ear', 'ly'])
  })

  it('ignores other threads, other turns, and empty pieces', async () => {
    const harness = await started('never', true)
    const running = turn(harness)
    const { peer } = harness
    peer.notify('item/started', { item: { type: 'agentMessage', id: 'answer-1', text: '', phase: 'final_answer' } })
    peer.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: '' })
    peer.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 'kept' })
    // A notification of another turn conflicts with a turn whose id is still pending, so wait until the id is known.
    await harness.answered
    peer.notify('item/started', { item: { type: 'agentMessage', id: 'other', phase: null } }, 'turn-1', 'thread-2')
    peer.notify('item/agentMessage/delta', { itemId: 'other', delta: 'x' }, 'turn-2')
    peer.notify('item/completed', { item: { type: 'agentMessage', id: 'answer-1', text: 'kept', phase: 'final_answer' } })
    complete(peer)
    await running
    expect(harness.answer).toEqual(['kept'])
  })

  it('hands out the whole text of an answer message that completes without having started', async () => {
    const harness = await started('never', true)
    const running = turn(harness)
    harness.peer.notify('item/completed', { item: { type: 'agentMessage', id: 'answer-1', text: 'whole', phase: 'final_answer' } })
    complete(harness.peer)
    await running
    expect(harness.answer).toEqual(['whole'])
  })

  it.each([
    ['a delta that is not text', (peer: Peer) => { peer.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 7 }) },
      'invalid agent message delta'],
    ['an agent message without an id', (peer: Peer) => {
      peer.notify('item/started', { item: { type: 'agentMessage', phase: null } })
    }, 'invalid item/started agent message id'],
    ['a completed agent message without an id', (peer: Peer) => {
      peer.notify('item/completed', { item: { type: 'agentMessage', text: 'x', phase: null } })
    }, 'invalid item/completed agent message id'],
  ])('fails the turn on %s', async (_case, send, message) => {
    const harness = await started('never', true)
    const running = turn(harness)
    send(harness.peer)
    await expect(running).rejects.toThrow(message)
  })

  it('is not needed: without it and outside read-only mode, started items and deltas are not read', async () => {
    const harness = await started('never', false)
    const running = turn(harness)
    harness.peer.send({ method: 'item/started', params: {} })
    harness.peer.send({ method: 'item/agentMessage/delta', params: {} })
    message(harness.peer, 'answer-1', 'final_answer', [], 'done')
    complete(harness.peer)
    await expect(running).resolves.toEqual({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' })
  })
})

describe('codexFailureFacts', () => {
  it('reads no facts from an error that is not a product failure', () => {
    expect(codexFailureFacts(new Error('task'))).toBeUndefined()
    expect(codexFailureFacts(new AggregateError([new Error('task')]))).toBeUndefined()
    expect(codexFailureFacts(undefined)).toBeUndefined()
  })
})
