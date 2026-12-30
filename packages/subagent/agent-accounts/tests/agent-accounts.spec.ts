/** The registry checks each registered agent CLI with its own status command, keeps the answer, and explains failed runs. */

import { homedir } from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import AgentAccounts, {
  AgentAccountError,
  type AgentAccountStatus, type AgentCliAccountProvider, type AgentCliId, type AgentCliStatusOutput, type Config,
} from '../src/index.ts'
import { AGENT_ACCOUNT_ERROR_CODES } from '../src/error.ts'
import { runStatusCommand, STATUS_OUTPUT_LIMIT_BYTES, untilAborted } from '../src/status-command.ts'
import { ScriptedSubprocess, type ScriptedStatusProcess } from './scripted-subprocess.ts'

const ID = brandString<AgentCliId>('fixture')

afterEach(() => { vi.useRealTimers() })

/** A provider whose status is the stdout word: `in`, `out`, or anything else for unknown. */
function provider(id: AgentCliId = ID, overrides: Partial<AgentCliAccountProvider> = {}) {
  const readStatus = vi.fn((output: AgentCliStatusOutput): AgentAccountStatus => {
    if (output.stdout === 'in') return { state: 'signed-in', method: 'subscription', plan: 'max' }
    if (output.stdout === 'out') return { state: 'signed-out' }
    return { state: 'unknown' }
  })
  const statusCommand = vi.fn(() => ({ argv: ['/opt/fixture/bin/fixture', 'auth', 'status'], env: { FIXTURE_HOME: '/fixture' }, graceMs: 50 }))
  const value: AgentCliAccountProvider = {
    id, product: 'Fixture CLI', loginCommand: 'fixture auth login', configDirVariable: 'FIXTURE_HOME', customConfigDir: false,
    statusCommand, readStatus, ...overrides,
  }
  return { value, readStatus, statusCommand }
}

async function registry(config: Partial<Config> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(ScriptedSubprocess)
  const fiber = ctx.plugin(AgentAccounts, config)
  await fiber.await()
  const subprocess = ctx.get('subprocess') as ScriptedSubprocess
  return { ctx, fiber, subprocess, accounts: ctx.agentAccounts }
}

function never(): AbortSignal {
  return new AbortController().signal
}

/** Hold every status command until the test replies to it. */
function hold(subprocess: ScriptedSubprocess): ScriptedStatusProcess[] {
  const held: ScriptedStatusProcess[] = []
  subprocess.respond = (process) => { held.push(process) }
  return held
}

const SIGNED_OUT_MESSAGE = 'Fixture CLI is not signed in. Ask the user to sign in with `fixture auth login` in a terminal; '
  + 'do not run it yourself.'
const DETAIL = 'Fixture failure (stage: start)'

describe('AgentAccounts', () => {
  it('validates its configuration with explicit defaults', () => {
    expect(AgentAccounts.Config({})).toEqual({ statusTtlMs: 60_000, statusTimeoutMs: 15_000 })
    expect(() => AgentAccounts.Config({ statusTimeoutMs: 0 })).toThrow()
    expect(() => AgentAccounts.Config({ statusTtlMs: -1 })).toThrow()
    expect(AGENT_ACCOUNT_ERROR_CODES).toEqual(['AGENT_ACCOUNT_SIGNED_OUT', 'AGENT_ACCOUNT_NOT_FOUND', 'AGENT_ACCOUNT_DUPLICATE'])
  })

  it('runs the provider status command with its fixed argv and environment and serves the parsed status', async () => {
    const { accounts, subprocess } = await registry()
    const cli = provider()
    accounts.register(cli.value)

    expect(await accounts.list()).toEqual({
      accounts: [{
        id: ID, product: 'Fixture CLI', loginCommand: 'fixture auth login', configDirVariable: 'FIXTURE_HOME',
        customConfigDir: false, status: { state: 'signed-in', method: 'subscription', plan: 'max' },
      }],
    })
    expect(subprocess.processes).toHaveLength(1)
    const spec = subprocess.processes[0]!.spec
    expect(spec).toMatchObject({
      argv: ['/opt/fixture/bin/fixture', 'auth', 'status'],
      cwd: homedir(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: STATUS_OUTPUT_LIMIT_BYTES },
        stderr: { maxBytes: STATUS_OUTPUT_LIMIT_BYTES },
      },
      graceMs: 50,
      env: { FIXTURE_HOME: '/fixture' },
    })
    expect(subprocess.processes[0]!.terminated).toBe(true)
    expect(cli.readStatus).toHaveBeenCalledWith({ stdout: 'in', stderr: '', exitCode: 0 })
  })

  it('answers from the cached status until it is older than statusTtlMs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { accounts, subprocess } = await registry({ statusTtlMs: 1_000 })
    accounts.register(provider().value)
    await accounts.list()
    vi.advanceTimersByTime(999)
    await accounts.list()
    expect(subprocess.processes).toHaveLength(1)
    vi.advanceTimersByTime(1)
    await accounts.list()
    expect(subprocess.processes).toHaveLength(2)
  })

  it('keeps no status when statusTtlMs is 0, and joins a check that is still running', async () => {
    const { accounts, subprocess } = await registry({ statusTtlMs: 0 })
    accounts.register(provider().value)
    const [first, second] = await Promise.all([accounts.list(), accounts.list()])
    expect(first).toEqual(second)
    expect(subprocess.processes).toHaveLength(1)
    await accounts.list()
    expect(subprocess.processes).toHaveLength(2)
  })

  it('answers a refresh with a check that starts after it, queuing at most one behind the running one', async () => {
    const { accounts, subprocess } = await registry()
    accounts.register(provider().value)
    const held = hold(subprocess)
    const listed = accounts.list()
    await vi.waitFor(() => { expect(held).toHaveLength(1) })
    const refreshes = [accounts.refresh(ID), accounts.refresh(ID), accounts.refresh(ID)]
    // A read while a refresh is queued joins the newer, queued check.
    const listedLater = accounts.list()
    await Promise.resolve()
    expect(held).toHaveLength(1)
    held[0]!.reply({ stdout: 'in' })
    expect((await listed).accounts[0]!.status.state).toBe('signed-in')
    await vi.waitFor(() => { expect(held).toHaveLength(2) })
    held[1]!.reply({ stdout: 'out', exitCode: 1 })
    for (const refreshed of await Promise.all(refreshes)) expect(refreshed.status).toEqual({ state: 'signed-out' })
    expect((await listedLater).accounts[0]!.status).toEqual({ state: 'signed-out' })
    expect((await accounts.list()).accounts[0]!.status).toEqual({ state: 'signed-out' })
    expect(held).toHaveLength(2)

    // With nothing running, a refresh starts at once.
    subprocess.respond = (process) => { process.reply({ stdout: 'in' }) }
    expect((await accounts.refresh(ID)).status.state).toBe('signed-in')
  })

  it('refuses to refresh an unknown id, or to register an id that is held, even for the same CLI', async () => {
    const { accounts } = await registry()
    await expect(accounts.refresh(brandString<AgentCliId>('missing'))).rejects.toMatchObject({
      name: 'AgentAccountError', code: 'AGENT_ACCOUNT_NOT_FOUND',
    })
    accounts.register(provider().value)
    expect(() => accounts.register(provider().value)).toThrow(AgentAccountError)
    expect(() => accounts.register(provider().value)).toThrow(expect.objectContaining({ code: 'AGENT_ACCOUNT_DUPLICATE' }))
  })

  it('checks and explains two registrations of one CLI apart, each with its own command', async () => {
    const { accounts, subprocess } = await registry()
    const other = brandString<AgentCliId>('other')
    const command = (home: string) => () => ({ argv: ['/opt/fixture/bin/fixture'], env: { FIXTURE_HOME: home }, graceMs: 50 })
    subprocess.respond = (process) => { process.reply({ stdout: process.spec.env?.['FIXTURE_HOME'] === '/in' ? 'in' : 'out' }) }
    const signedIn = accounts.register(provider(ID, { statusCommand: command('/in') }).value)
    const signedOut = accounts.register(provider(other, { statusCommand: command('/out') }).value)
    expect((await accounts.list()).accounts.map(entry => [entry.id, entry.status.state])).toEqual([[ID, 'signed-in'], [other, 'signed-out']])
    await expect(signedIn.explainFailure(new Error('run failed'), DETAIL, never())).resolves.toBeUndefined()
    await expect(signedOut.explainFailure(new Error('run failed'), DETAIL, never())).resolves.toBeInstanceOf(AgentAccountError)
    signedIn.dispose()
    expect((await accounts.list()).accounts.map(entry => [entry.id, entry.status.state])).toEqual([[other, 'signed-out']])
  })

  it('passes the removal of a parent environment entry to the status command', async () => {
    const { accounts, subprocess } = await registry()
    const statusCommand = () => ({ argv: ['/opt/fixture/bin/fixture'], env: { FIXTURE_BACKEND: undefined }, graceMs: 50 })
    accounts.register(provider(ID, { statusCommand }).value)
    await accounts.list()
    expect(subprocess.processes[0]!.spec.env).toHaveProperty('FIXTURE_BACKEND', undefined)
  })

  it('lists CLIs in registration order and withdraws a disposed one', async () => {
    const { accounts, subprocess } = await registry()
    const second = brandString<AgentCliId>('second')
    const first = accounts.register(provider().value)
    accounts.register(provider(second, { product: 'Second CLI', customConfigDir: true }).value)
    const listed = await accounts.list()
    expect(listed.accounts.map(entry => [entry.id, entry.customConfigDir])).toEqual([[ID, false], [second, true]])
    first.dispose()
    first.dispose()
    expect((await accounts.list()).accounts.map(entry => entry.id)).toEqual([second])
    const checks = subprocess.processes.length
    await expect(first.explainFailure(new Error('run failed'), DETAIL, never())).resolves.toBeUndefined()
    expect(subprocess.processes).toHaveLength(checks)
    // The id is free again once its registration is gone.
    expect(() => accounts.register(provider().value)).not.toThrow()
  })

  describe('explainFailure', () => {
    it('explains a failure while the CLI is signed out, keeping the failure as the cause and its text in the message', async () => {
      const { accounts, subprocess } = await registry()
      const handle = accounts.register(provider().value)
      subprocess.respond = (process) => { process.reply({ stdout: 'out', exitCode: 1 }) }
      const cause = new Error('run failed')
      const explained = await handle.explainFailure(cause, DETAIL, never())
      expect(explained).toBeInstanceOf(AgentAccountError)
      expect(explained).toMatchObject({ name: 'AgentAccountError', code: 'AGENT_ACCOUNT_SIGNED_OUT', message: `${SIGNED_OUT_MESSAGE}\n${DETAIL}` })
      expect(explained?.cause).toBe(cause)
    })

    it('names the configuration folder variable when the run environment sets it', async () => {
      const { accounts, subprocess } = await registry()
      const handle = accounts.register(provider(ID, { customConfigDir: true }).value)
      subprocess.respond = (process) => { process.reply({ stdout: 'out', exitCode: 1 }) }
      expect((await handle.explainFailure(new Error('run failed'), DETAIL, never()))?.message).toBe(
        `${SIGNED_OUT_MESSAGE} Subagent runs have \`FIXTURE_HOME\` set, so the sign-in must use the same value.\n${DETAIL}`,
      )
    })

    it('leaves the failure alone for a signed-in or unknown CLI', async () => {
      const { accounts, subprocess } = await registry()
      const handle = accounts.register(provider().value)
      await expect(handle.explainFailure(new Error('run failed'), DETAIL, never())).resolves.toBeUndefined()
      subprocess.respond = (process) => { process.reply({ stdout: 'garbled' }) }
      await expect(handle.explainFailure(new Error('run failed'), DETAIL, never())).resolves.toBeUndefined()
    })

    it('runs a new check instead of trusting a cached status, and caches its answer', async () => {
      const { accounts, subprocess } = await registry()
      const handle = accounts.register(provider().value)
      await accounts.list()
      subprocess.respond = (process) => { process.reply({ stdout: 'out', exitCode: 1 }) }
      expect(await handle.explainFailure(new Error('run failed'), DETAIL, never())).toBeInstanceOf(AgentAccountError)
      expect(subprocess.processes).toHaveLength(2)
      expect((await accounts.list()).accounts[0]!.status).toEqual({ state: 'signed-out' })
      expect(subprocess.processes).toHaveLength(2)
    })

    it('waits for a check queued behind one that started before the failure', async () => {
      const { accounts, subprocess } = await registry()
      const handle = accounts.register(provider().value)
      const held = hold(subprocess)
      const listed = accounts.list()
      await vi.waitFor(() => { expect(held).toHaveLength(1) })
      const explained = handle.explainFailure(new Error('run failed'), DETAIL, never())
      held[0]!.reply({ stdout: 'in' })
      await listed
      await vi.waitFor(() => { expect(held).toHaveLength(2) })
      held[1]!.reply({ stdout: 'out', exitCode: 1 })
      expect(await explained).toBeInstanceOf(AgentAccountError)
    })

    it('stops waiting when the caller aborts, while the shared check keeps running', async () => {
      const { accounts, subprocess } = await registry()
      const handle = accounts.register(provider().value)
      const held = hold(subprocess)
      const aborted = new AbortController()
      aborted.abort(new Error('caller left'))
      await expect(handle.explainFailure(new Error('run failed'), DETAIL, aborted.signal)).resolves.toBeUndefined()
      expect(held).toHaveLength(0)

      const leaving = new AbortController()
      const waiting = handle.explainFailure(new Error('run failed'), DETAIL, leaving.signal)
      await vi.waitFor(() => { expect(held).toHaveLength(1) })
      leaving.abort(new Error('caller left later'))
      await expect(waiting).resolves.toBeUndefined()
      expect(held[0]!.terminated).toBe(false)
      held[0]!.reply({ stdout: 'out', exitCode: 1 })
      expect((await accounts.list()).accounts[0]!.status.state).toBe('signed-out')
      expect(held).toHaveLength(1)
    })
  })

  describe('failed checks report unknown and log a reason without output', () => {
    async function failing(config: Partial<Config> = {}) {
      const harness = await registry({ statusTtlMs: 0, ...config })
      const warn = vi.spyOn(harness.ctx.logger, 'warn').mockImplementation(() => {})
      return { ...harness, warn }
    }

    function status(view: Awaited<ReturnType<AgentAccounts['list']>>) {
      return view.accounts[0]!.status
    }

    it('when the lookup behind an asynchronous command finds nothing or fails', async () => {
      const { accounts, warn, subprocess } = await failing()
      const statusCommand = vi.fn((_signal: AbortSignal) => Promise.resolve(undefined))
      const missing = accounts.register(provider(ID, { statusCommand }).value)
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(statusCommand).toHaveBeenCalledWith(expect.any(AbortSignal))
      expect(warn).toHaveBeenLastCalledWith(
        'agentAccounts: %s status check failed: %s', ID, 'the executable is not installed for this platform',
      )
      missing.dispose()
      const failure = Object.assign(new Error('lookup failed in /home/person'), { code: 'LOOKUP_FAILED' })
      accounts.register(provider(ID, { statusCommand: () => Promise.reject(failure) }).value)
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'check (LOOKUP_FAILED)')
      expect(subprocess.processes).toHaveLength(0)
    })

    it('when the executable is missing or the provider cannot build its command or parse the output', async () => {
      const { accounts, warn, subprocess } = await failing()
      const missing = accounts.register(provider(ID, { statusCommand: () => undefined }).value)
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith(
        'agentAccounts: %s status check failed: %s', ID, 'the executable is not installed for this platform',
      )
      missing.dispose()

      const missingModule = Object.assign(new Error('Cannot find module /home/person/sdk'), { code: 'MODULE_NOT_FOUND' })
      const statusCommand = (): never => { throw missingModule }
      const handle = accounts.register(provider(ID, { statusCommand }).value)
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'check (MODULE_NOT_FOUND)')
      expect(subprocess.processes).toHaveLength(0)
      handle.dispose()

      const readStatus = (): never => { throw new Error('unexpected person@example.com') }
      accounts.register(provider(ID, { readStatus }).value)
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'check (no error code)')
    })

    it('when the spawn is refused or rejected', async () => {
      const { accounts, warn, subprocess } = await failing()
      accounts.register(provider().value)
      subprocess.refuse = Object.assign(new Error('spawn /home/person/fixture EACCES'), { code: 'EACCES' })
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'spawn (EACCES)')

      subprocess.refuse = undefined
      subprocess.respond = (process) => { process.reject(Object.assign(new Error('spawn /home/person/fixture ENOENT'), { code: 'ENOENT' })) }
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'spawn (ENOENT)')
    })

    it('when the command ends by a signal or exceeds the output bound', async () => {
      const { accounts, warn, subprocess } = await failing()
      const cli = provider()
      accounts.register(cli.value)
      subprocess.respond = (process) => { process.reply({ exitCode: null, signal: 'SIGKILL' }) }
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'signal')

      subprocess.respond = (process) => { process.reply({ stdout: 'in', truncated: true }) }
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'too-large')
      expect(cli.readStatus).not.toHaveBeenCalled()
    })

    it('when the deadline elapses, after terminating the command', async () => {
      const { accounts, warn, subprocess } = await failing({ statusTimeoutMs: 20 })
      accounts.register(provider().value)
      subprocess.respond = () => {}
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(subprocess.processes[0]!.terminated).toBe(true)
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'timeout')
    })

    it('when the process range outlives the command past the deadline', async () => {
      const { accounts, warn, subprocess } = await failing({ statusTimeoutMs: 20 })
      const cli = provider()
      accounts.register(cli.value)
      subprocess.respond = (process) => {
        process.lingering = true
        process.reply({ stdout: 'in' })
      }
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'timeout')
      expect(cli.readStatus).not.toHaveBeenCalled()
      // A rejection that is no object has no code either.
      subprocess.processes[0]!.lose('range of /home/person/fixture lost')
      await vi.waitFor(() => {
        expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status command may still run: %s', ID, 'no error code')
      })
    })

    it('without spawning when the registry has already unloaded', async () => {
      const { subprocess } = await registry()
      const unloaded = new AbortController()
      unloaded.abort(new Error('registry disposed'))
      subprocess.respond = () => {}
      const { statusCommand } = provider()
      const ownExit = vi.fn()
      await expect(runStatusCommand(subprocess, statusCommand, 1_000, unloaded.signal, ownExit)).resolves.toEqual({
        kind: 'failed', reason: 'cancelled',
      })
      expect(statusCommand).not.toHaveBeenCalled()
      expect(subprocess.processes).toHaveLength(0)
      expect(ownExit).not.toHaveBeenCalled()
    })

    it('when the lookup of the executable exceeds the deadline, even one that ignores its signal', async () => {
      const { accounts, warn, subprocess } = await failing({ statusTimeoutMs: 20 })
      const statusCommand = vi.fn((_signal: AbortSignal) => new Promise<undefined>(() => {}))
      accounts.register(provider(ID, { statusCommand }).value)
      expect(status(await accounts.list())).toEqual({ state: 'unknown' })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s status check failed: %s', ID, 'timeout')
      expect(statusCommand.mock.calls[0]![0].aborted).toBe(true)
      expect(subprocess.processes).toHaveLength(0)
    })

    it('without a log entry when the registry unloads during the lookup', async () => {
      const { accounts, warn, subprocess, fiber } = await failing()
      const statusCommand = vi.fn((signal: AbortSignal) => new Promise<undefined>((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('lookup aborted')) })
      }))
      accounts.register(provider(ID, { statusCommand }).value)
      const listed = accounts.list()
      await vi.waitFor(() => { expect(statusCommand).toHaveBeenCalled() })
      await fiber.dispose()
      expect(status(await listed)).toEqual({ state: 'unknown' })
      expect(warn).not.toHaveBeenCalled()
      expect(subprocess.processes).toHaveLength(0)
    })

    it('without a log entry when the registry unloads during the command', async () => {
      const { accounts, warn, subprocess, fiber } = await failing()
      accounts.register(provider().value)
      subprocess.respond = () => {}
      const listed = accounts.list()
      await vi.waitFor(() => { expect(subprocess.processes).toHaveLength(1) })
      await fiber.dispose()
      expect(status(await listed)).toEqual({ state: 'unknown' })
      expect(warn).not.toHaveBeenCalled()
    })
  })

  it('does not wait on a signal that has already aborted', async () => {
    await expect(untilAborted(new Promise<string>(() => {}), AbortSignal.abort())).resolves.toBeUndefined()
  })

  describe('unloading', () => {
    /** Dispose the registry and report whether it finished, letting every already queued callback run first. */
    function unload(fiber: { dispose: () => Promise<void> }) {
      let finished = false
      const disposal = fiber.dispose().then(() => { finished = true })
      return { disposal, finished: async () => { await setImmediate(); return finished } }
    }

    it('waits until the process range of a running check is empty, and starts no queued check', async () => {
      const { accounts, subprocess, fiber } = await registry()
      accounts.register(provider().value)
      subprocess.respond = (process) => { process.lingering = true }
      const listed = accounts.list()
      const refreshed = accounts.refresh(ID)
      await vi.waitFor(() => { expect(subprocess.processes).toHaveLength(1) })
      const process = subprocess.processes[0]!
      await setImmediate()

      const { disposal, finished } = unload(fiber)
      expect(await finished()).toBe(false)
      expect(process.terminated).toBe(true)
      process.release()
      await disposal
      expect((await listed).accounts[0]!.status).toEqual({ state: 'unknown' })
      expect((await refreshed).status).toEqual({ state: 'unknown' })
      expect(subprocess.processes).toHaveLength(1)
    })

    it('waits for the range of a check that already reported its timeout', async () => {
      const { accounts, subprocess, fiber } = await registry({ statusTimeoutMs: 20 })
      accounts.register(provider().value)
      subprocess.respond = (process) => { process.lingering = true }
      expect((await accounts.list()).accounts[0]!.status).toEqual({ state: 'unknown' })

      const { disposal, finished } = unload(fiber)
      expect(await finished()).toBe(false)
      subprocess.processes[0]!.release()
      await disposal
    })
  })
})
