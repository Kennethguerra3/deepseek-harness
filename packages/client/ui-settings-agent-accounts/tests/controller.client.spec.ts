/** The page controller: one shared list read, per-CLI re-checks, and answers dropped after a reconnect or unload. */
import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentAccountEntry, AgentAccountsView, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { AgentAccountsController, type AgentAccountsRemote } from '../src/client/agent-accounts-controller.ts'

const CLAUDE = brandString<AgentCliId>('claude-code')
const CODEX = brandString<AgentCliId>('codex')

function entry(id: AgentCliId, status: AgentAccountEntry['status']): AgentAccountEntry {
  return {
    id, product: id === CLAUDE ? 'Claude Code' : 'Codex', loginCommand: `${id} login`, configDirVariable: 'HOME_DIR',
    customConfigDir: false, status,
  }
}

function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

function failed<T>(): RemoteResult<T> {
  return { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
}

function scripted() {
  const list = vi.fn<() => Promise<RemoteResult<AgentAccountsView>>>()
  const refresh = vi.fn<(id: AgentCliId) => Promise<RemoteResult<AgentAccountEntry>>>()
  const remote: AgentAccountsRemote = { list, refresh }
  return { list, refresh, controller: new AgentAccountsController(remote) }
}

describe('AgentAccountsController', () => {
  it('shares one list read between concurrent loads and keeps accounts across a failed read', async () => {
    const { list, controller } = scripted()
    const signedIn = entry(CLAUDE, { state: 'signed-in', method: 'subscription', plan: 'max' })
    list.mockResolvedValueOnce(ok({ accounts: [signedIn] }))
    expect(controller.store.getSnapshot().phase).toBe('idle')
    const first = controller.load()
    expect(controller.load()).toBe(first)
    expect(controller.store.getSnapshot().phase).toBe('loading')
    await first
    expect(list).toHaveBeenCalledTimes(1)
    expect(controller.store.getSnapshot()).toEqual({ phase: 'ready', accounts: [signedIn], refreshing: [], refreshFailed: [] })

    list.mockResolvedValueOnce(failed())
    const second = controller.load()
    expect(controller.store.getSnapshot().phase).toBe('ready')
    await second
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'failed', accounts: [signedIn] })
  })

  it('replaces one entry after a re-check and marks a re-check that did not reach the Host', async () => {
    const { list, refresh, controller } = scripted()
    list.mockResolvedValue(ok({ accounts: [entry(CLAUDE, { state: 'signed-out' }), entry(CODEX, { state: 'unknown' })] }))
    await controller.load()

    const answer = Promise.withResolvers<RemoteResult<AgentAccountEntry>>()
    refresh.mockReturnValueOnce(answer.promise)
    const pending = controller.refresh(CLAUDE)
    expect(controller.store.getSnapshot().refreshing).toEqual([CLAUDE])
    await controller.refresh(CLAUDE)
    expect(refresh).toHaveBeenCalledTimes(1)
    const signedIn = entry(CLAUDE, { state: 'signed-in', method: 'api-key' })
    answer.resolve(ok(signedIn))
    await pending
    expect(controller.store.getSnapshot()).toMatchObject({ refreshing: [], accounts: [signedIn, entry(CODEX, { state: 'unknown' })] })

    refresh.mockResolvedValueOnce(failed())
    await controller.refresh(CODEX)
    expect(controller.store.getSnapshot()).toMatchObject({ refreshing: [], refreshFailed: [CODEX] })
    refresh.mockResolvedValueOnce(ok(entry(CODEX, { state: 'signed-out' })))
    const retry = controller.refresh(CODEX)
    expect(controller.store.getSnapshot().refreshFailed).toEqual([])
    await retry
    expect(controller.store.getSnapshot().accounts[1]).toEqual(entry(CODEX, { state: 'signed-out' }))

    refresh.mockResolvedValueOnce(failed())
    await controller.refresh(CODEX)
    expect(controller.store.getSnapshot().refreshFailed).toEqual([CODEX])
    await controller.load()
    expect(controller.store.getSnapshot().refreshFailed).toEqual([])
  })

  it('reads again on reconnect only after a first read, and drops answers from the replaced connection', async () => {
    const { list, refresh, controller } = scripted()
    await controller.reconnect()
    expect(list).not.toHaveBeenCalled()

    const stale = Promise.withResolvers<RemoteResult<AgentAccountsView>>()
    list.mockReturnValueOnce(stale.promise)
    const first = controller.load()
    const current = entry(CODEX, { state: 'signed-in', method: 'subscription' })
    list.mockResolvedValueOnce(ok({ accounts: [current] }))
    const second = controller.reconnect()
    expect(controller.load()).not.toBe(first)
    stale.resolve(ok({ accounts: [entry(CLAUDE, { state: 'signed-out' })] }))
    await first
    await second
    expect(controller.store.getSnapshot().accounts).toEqual([current])
    expect(list).toHaveBeenCalledTimes(2)

    const late = Promise.withResolvers<RemoteResult<AgentAccountEntry>>()
    refresh.mockReturnValueOnce(late.promise)
    const pending = controller.refresh(CODEX)
    list.mockResolvedValueOnce(ok({ accounts: [current] }))
    await controller.reconnect()
    expect(controller.store.getSnapshot().refreshing).toEqual([])
    late.resolve(ok(entry(CODEX, { state: 'signed-out' })))
    await pending
    expect(controller.store.getSnapshot().accounts).toEqual([current])
  })

  it('ignores every answer after dispose', async () => {
    const { list, controller } = scripted()
    const answer = Promise.withResolvers<RemoteResult<AgentAccountsView>>()
    list.mockReturnValueOnce(answer.promise)
    const pending = controller.load()
    controller.dispose()
    answer.resolve(ok({ accounts: [entry(CLAUDE, { state: 'signed-out' })] }))
    await pending
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'loading', accounts: [] })
  })
})
