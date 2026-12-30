#!/usr/bin/env node
/**
 * A scripted stand-in for the Codex CLI that never contacts a model. `login status` prints the line that
 * `CODEX_MOCK_LOGIN` selects; `app-server --stdio` answers the JSON-RPC handshake and plays the turn that
 * `CODEX_MOCK_SCENARIO` selects. Every argv and every frame it receives is appended to `CODEX_MOCK_LOG`, one JSON
 * object per line. A granted file or command approval writes `approved.txt` in the working directory, so a test can
 * tell a refused approval from a granted one by the folder alone.
 */

import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

type Frame = Record<string, unknown>

const args = process.argv.slice(2)
const scenario = process.env.CODEX_MOCK_SCENARIO ?? 'answer'
const THREAD = 'thread-1'
const TURN = 'turn-1'

function record(entry: unknown): void {
  const log = process.env.CODEX_MOCK_LOG
  if (log !== undefined) appendFileSync(log, `${JSON.stringify(entry)}\n`)
}

function send(frame: Frame): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

function notify(method: string, params: Frame): void {
  send({ method, params: { threadId: THREAD, turnId: TURN, ...params } })
}

function stayAlive(): void {
  setInterval(() => {}, 1_000_000)
}

record({ argv: args })

function login(): void {
  const lines: Record<string, readonly [string, number]> = {
    chatgpt: ['Logged in using ChatGPT\n', 0],
    'api-key': ['Logged in using an API key - sk-proj-***\n', 0],
    other: ['Logged in\n', 0],
    'signed-out': ['Not logged in\n', 1],
    garbled: ['Something else\n', 0],
    huge: [`Logged in using ChatGPT\n${'x'.repeat(70_000)}\n`, 0],
  }
  const selected = process.env.CODEX_MOCK_LOGIN ?? 'chatgpt'
  if (selected === 'hang') {
    stayAlive()
    return
  }
  const [line, code] = lines[selected]!
  // Codex 0.153 prints the status on stderr.
  process.stderr.write(line, () => { process.exit(code) })
}

/** Server requests waiting for the client's answer, by id. */
const answers = new Map<string, (result: Frame) => void>()

function ask(id: string, method: string, params: Frame): Promise<Frame> {
  return new Promise((resolve) => {
    answers.set(id, resolve)
    send({ id, method, params: { threadId: THREAD, turnId: TURN, ...params } })
  })
}

function agentMessage(id: string, phase: string | null, deltas: readonly string[], text: string): void {
  notify('item/started', { item: { type: 'agentMessage', id, text: '', phase } })
  for (const delta of deltas) notify('item/agentMessage/delta', { itemId: id, delta })
  notify('item/completed', { item: { type: 'agentMessage', id, text, phase } })
}

function completeTurn(status = 'completed', error: unknown = null): void {
  notify('turn/completed', { turn: { id: TURN, status, items: [], error } })
}

/** Grant writes the file that a granted approval would let Codex write. */
function apply(result: Frame): void {
  if (result.decision === 'accept' || result.decision === 'acceptForSession') {
    writeFileSync(join(process.cwd(), 'approved.txt'), 'written by a granted approval\n')
  }
}

async function playTurn(): Promise<void> {
  if (scenario.startsWith('item:')) {
    notify('item/started', { item: { type: scenario.slice('item:'.length), id: 'step-1' } })
    agentMessage('answer-1', 'final_answer', ['after the step'], 'after the step')
    completeTurn()
    return
  }
  switch (scenario) {
    case 'answer':
      agentMessage('note-1', 'commentary', ['Let me look.'], 'Let me look.')
      notify('item/started', { item: { type: 'commandExecution', id: 'cmd-1', command: 'ls', status: 'inProgress' } })
      notify('item/completed', { item: { type: 'commandExecution', id: 'cmd-1', command: 'ls', status: 'completed' } })
      agentMessage('answer-1', 'final_answer', ['Hel', 'lo'], 'Hello')
      completeTurn()
      return
    case 'messages':
      agentMessage('answer-1', null, ['First'], 'First')
      agentMessage('answer-2', 'final_answer', ['Sec'], 'Second')
      agentMessage('answer-3', 'final_answer', ['Thrid'], 'Third')
      agentMessage('answer-4', 'final_answer', [], 'Fourth')
      completeTurn()
      return
    case 'file-approval':
      apply(await ask('approval-1', 'item/fileChange/requestApproval', { itemId: 'change-1', reason: null }))
      agentMessage('answer-1', 'final_answer', ['done'], 'done')
      completeTurn()
      return
    case 'command-approval':
      apply(await ask('approval-1', 'item/commandExecution/requestApproval', {
        itemId: 'cmd-1', command: 'echo written > approved.txt', availableDecisions: ['accept', 'decline', 'cancel'],
      }))
      agentMessage('answer-1', 'final_answer', ['done'], 'done')
      completeTurn()
      return
    case 'permissions-approval':
      await ask('approval-1', 'item/permissions/requestApproval', { itemId: 'cmd-1', permissions: {} })
      completeTurn()
      return
    case 'usage-limit':
      completeTurn('failed', { message: 'limit', codexErrorInfo: 'usageLimitExceeded' })
      return
    case 'context-window':
      completeTurn('failed', { message: 'too long', codexErrorInfo: 'contextWindowExceeded' })
      return
    case 'disconnected':
      completeTurn('failed', { message: 'gone', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } } })
      return
    case 'crash':
      process.exit(3)
      break
    case 'flood':
      agentMessage('answer-1', 'final_answer', ['0123456789', 'abcdef'], '0123456789abcdef')
      completeTurn()
      return
    case 'hang':
      agentMessage('answer-1', 'final_answer', ['partial'], 'partial')
      return
    default:
      throw new Error(`mock-codex: unknown scenario ${scenario}`)
  }
}

function threadStartResult(params: Frame): Frame {
  const confirmed = { type: 'readOnly', access: { type: 'fullAccess' }, networkAccess: false }
  const sandbox: Record<string, Frame> = {
    'unconfirmed-sandbox': { type: 'workspaceWrite', writableRoots: [], networkAccess: false },
    network: { ...confirmed, networkAccess: true },
  }
  return {
    thread: { id: THREAD, ephemeral: true },
    model: 'gpt-mock',
    cwd: params.cwd,
    approvalPolicy: scenario === 'approval-policy' ? 'on-request' : 'never',
    sandbox: sandbox[scenario] ?? confirmed,
  }
}

function serve(): void {
  if (scenario === 'exit-at-initialize') process.exit(2)
  const lines = createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    const frame = JSON.parse(line) as Frame
    record(frame)
    if (frame.method === undefined) {
      answers.get(String(frame.id))?.(frame.result as Frame)
      return
    }
    switch (frame.method) {
      case 'initialize':
        if (scenario !== 'hang-initialize') send({ id: frame.id, result: { userAgent: 'mock-codex' } })
        return
      case 'thread/start':
        send({ id: frame.id, result: threadStartResult(frame.params as Frame) })
        return
      case 'turn/start':
        send({ id: frame.id, result: { turn: { id: TURN, status: 'inProgress', items: [] } } })
        void playTurn()
        return
      case 'turn/interrupt':
        send({ id: frame.id, result: {} })
    }
  })
  lines.on('close', () => { process.exit(0) })
}

if (args[0] === 'login') login()
else serve()
