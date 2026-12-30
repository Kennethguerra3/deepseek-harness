/** The registry checks each registered agent CLI with its own status command, keeps the answer, and explains failed runs. */

import { homedir } from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import AgentAccounts, {
  AgentAccountError,
  type AgentAccountStatus, type AgentCliAccountProvider, type AgentCliActivation, type AgentCliCandidate, type AgentCliId,
  type AgentCliQuotaCommand, type AgentCliStatusOutput, type AgentQuotaWindow, type Config,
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
    expect(AGENT_ACCOUNT_ERROR_CODES).toEqual([
      'AGENT_ACCOUNT_SIGNED_OUT', 'AGENT_ACCOUNT_NOT_FOUND', 'AGENT_ACCOUNT_DUPLICATE', 'AGENT_ACCOUNT_NO_QUOTA_COMMAND',
      'AGENT_ACCOUNT_QUOTA_NEEDS_SIGN_IN', 'AGENT_ACCOUNT_SCRIPT_ONLY',
    ])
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

  describe('catalog candidates', () => {
    const ACTIVATIONS: readonly AgentCliActivation[] = [
      { bundle: '@fixture/route', role: 'route', onDemand: false },
      { bundle: '@fixture/subagents', row: 'subagent-fixture', role: 'subagent', onDemand: true },
    ]
    const CANDIDATE = brandString<AgentCliId>('catalog:fixture')

    function candidate(id: AgentCliId = CANDIDATE, overrides: Partial<AgentCliAccountProvider> = {}): AgentCliCandidate {
      return { ...provider(id, overrides).value, activations: ACTIVATIONS }
    }

    it('lists a candidate with its activations until it is withdrawn', async () => {
      const { accounts, subprocess } = await registry()
      const withdraw = accounts.registerCandidate(candidate())
      expect(await accounts.list()).toEqual({
        accounts: [{
          id: CANDIDATE, product: 'Fixture CLI', loginCommand: 'fixture auth login', configDirVariable: 'FIXTURE_HOME',
          customConfigDir: false, status: { state: 'signed-in', method: 'subscription', plan: 'max' },
          candidate: true, activations: ACTIVATIONS,
        }],
      })
      expect(subprocess.processes.map(process => process.spec.argv)).toEqual([['/opt/fixture/bin/fixture', 'auth', 'status']])
      withdraw()
      withdraw()
      expect(await accounts.list()).toEqual({ accounts: [] })
    })

    it('hides a candidate while a registration has its product; those registrations take its place and activations', async () => {
      const { accounts, subprocess } = await registry()
      const before = brandString<AgentCliId>('before')
      const route = brandString<AgentCliId>('route')
      accounts.register(provider(before, { product: 'Before CLI' }).value)
      accounts.registerCandidate(candidate())
      accounts.registerCandidate(candidate(brandString<AgentCliId>('catalog:other'), { product: 'Other CLI' }))
      const first = accounts.register(provider(ID).value)
      const second = accounts.register(provider(route).value)
      const listed = await accounts.list()
      expect(listed.accounts.map(entry => [entry.id, entry.candidate, entry.activations])).toEqual([
        [before, undefined, undefined],
        [ID, undefined, ACTIVATIONS],
        [route, undefined, ACTIVATIONS],
        [brandString<AgentCliId>('catalog:other'), true, ACTIVATIONS],
      ])
      // The hidden candidate ran no status command.
      expect(subprocess.processes).toHaveLength(4)
      first.dispose()
      expect((await accounts.list()).accounts.map(entry => entry.id)).toEqual([before, route, 'catalog:other'])
      second.dispose()
      expect((await accounts.list()).accounts.map(entry => [entry.id, entry.candidate])).toEqual([
        [before, undefined], [CANDIDATE, true], ['catalog:other', true],
      ])
    })

    it('refreshes a candidate, hidden or listed, with its own command and activations', async () => {
      const { accounts, subprocess } = await registry()
      accounts.registerCandidate(candidate())
      subprocess.respond = (process) => { process.reply({ stdout: 'out', exitCode: 1 }) }
      expect(await accounts.refresh(CANDIDATE)).toMatchObject({ id: CANDIDATE, candidate: true, status: { state: 'signed-out' } })
      accounts.register(provider(ID).value)
      expect(await accounts.refresh(CANDIDATE)).toMatchObject({ candidate: true, activations: ACTIVATIONS })
      expect(await accounts.refresh(ID)).toEqual(expect.objectContaining({ id: ID, activations: ACTIVATIONS }))
      expect(await accounts.refresh(ID)).not.toHaveProperty('candidate')
      expect(subprocess.processes).toHaveLength(4)
    })

    it('refuses a candidate whose id any registration holds, or whose product another candidate names', async () => {
      const { accounts } = await registry()
      accounts.register(provider().value)
      expect(() => accounts.registerCandidate(candidate(ID))).toThrow(expect.objectContaining({ code: 'AGENT_ACCOUNT_DUPLICATE' }))
      const withdraw = accounts.registerCandidate(candidate())
      expect(() => accounts.registerCandidate(candidate(brandString<AgentCliId>('catalog:twin'))))
        .toThrow(expect.objectContaining({ name: 'AgentAccountError', code: 'AGENT_ACCOUNT_DUPLICATE' }))
      expect(() => accounts.register(provider(CANDIDATE).value)).toThrow(expect.objectContaining({ code: 'AGENT_ACCOUNT_DUPLICATE' }))
      // A late disposer of a withdrawn candidate leaves a later registration of its id alone.
      withdraw()
      accounts.register(provider(CANDIDATE, { product: 'Later CLI' }).value)
      withdraw()
      expect((await accounts.list()).accounts.map(entry => entry.id)).toEqual([ID, CANDIDATE])
    })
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

  describe('failed checks report unknown and log a reason without output, and a missing CLI is no failure', () => {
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
      expect(status(await accounts.list())).toEqual({ state: 'not-installed' })
      expect(statusCommand).toHaveBeenCalledWith(expect.any(AbortSignal))
      expect(warn).not.toHaveBeenCalled()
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
      expect(status(await accounts.list())).toEqual({ state: 'not-installed' })
      expect(warn).not.toHaveBeenCalled()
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

  describe('usage limits', () => {
    const AT = 1_767_000_000_000
    const HOUR = 3_600_000
    const FIVE_HOUR: AgentQuotaWindow = { window: 'five-hour', used: 0.25, resetsAt: AT + HOUR, state: 'ok', observedAt: AT }
    const WEEKLY: AgentQuotaWindow = { window: 'weekly', state: 'warning', observedAt: AT }
    const CANDIDATE = brandString<AgentCliId>('catalog:fixture')
    const ACTIVATIONS: readonly AgentCliActivation[] = [{ bundle: '@fixture/subagents', role: 'subagent', onDemand: false }]

    /** A usage command that prints `left <percent>` and reads it back as one window. */
    function usage(overrides: Partial<AgentCliQuotaCommand> = {}) {
      const command = vi.fn((_signal: AbortSignal) => ({ argv: ['/opt/fixture/bin/fixture', 'usage'], env: {}, graceMs: 50 }))
      const read = vi.fn((output: AgentCliStatusOutput, observedAt: number): AgentQuotaWindow[] => {
        const left = /^left (\d+)$/u.exec(output.stdout)?.[1]
        return left === undefined ? [] : [{ window: 'other', used: (100 - Number(left)) / 100, state: 'ok', observedAt }]
      })
      const source: AgentCliQuotaCommand = { kind: 'command', command, read, ...overrides }
      return { source, command, read }
    }

    async function quotaOf(accounts: AgentAccounts, id: AgentCliId = ID) {
      return (await accounts.list()).accounts.find(entry => entry.id === id)?.quota
    }

    it('keeps the windows a requests source reports, one per period, with only their known fields', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: AT })
      const { accounts } = await registry()
      const handle = accounts.register(provider(ID, { quota: { kind: 'requests' } }).value)
      expect(await quotaOf(accounts)).toEqual({ source: 'requests', report: { state: 'pending' } })

      handle.reportQuota(FIVE_HOUR)
      // A field the type does not name, such as an account a provider attached by mistake, never reaches Settings.
      const weekly: AgentQuotaWindow = { ...WEEKLY, resetsAt: AT + 2 * HOUR }
      const attached = { ...weekly, account: 'person@example.com' }
      handle.reportQuota(attached)
      handle.reportQuota({ ...FIVE_HOUR, used: 0.5 })
      expect(await quotaOf(accounts)).toEqual({
        source: 'requests', report: { state: 'reported', windows: [weekly, { ...FIVE_HOUR, used: 0.5 }] },
      })

      // A window whose period has ended drops out; with none left the report waits for the next request again.
      handle.reportQuota({ ...WEEKLY, resetsAt: AT + HOUR })
      vi.setSystemTime(AT + HOUR)
      expect(await quotaOf(accounts)).toEqual({ source: 'requests', report: { state: 'pending' } })

      handle.dispose()
      handle.reportQuota(FIVE_HOUR)
      expect(await quotaOf(accounts)).toBeUndefined()
    })

    it('drops an earlier window without a renewal time once a later request reports a limit that runs', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: AT })
      const { accounts } = await registry()
      const handle = accounts.register(provider(ID, { quota: { kind: 'requests' } }).value)
      // A refusal that names no period and no renewal time would otherwise hold until the Host restarts.
      const refused: AgentQuotaWindow = { window: 'other', state: 'reached', observedAt: AT }
      handle.reportQuota(refused)
      const stillRefused: AgentQuotaWindow = { ...FIVE_HOUR, state: 'reached', observedAt: AT + 1 }
      handle.reportQuota(stillRefused)
      expect(await quotaOf(accounts)).toEqual({ source: 'requests', report: { state: 'reported', windows: [refused, stillRefused] } })

      const running: AgentQuotaWindow = { ...WEEKLY, observedAt: AT + 2 }
      handle.reportQuota(running)
      expect(await quotaOf(accounts)).toEqual({
        source: 'requests', report: { state: 'reported', windows: [stillRefused, running] },
      })
    })

    it('ignores reports from a registration whose source is not its requests', async () => {
      const { accounts } = await registry()
      const silent = accounts.register(provider().value)
      silent.reportQuota(FIVE_HOUR)
      expect(await quotaOf(accounts)).toBeUndefined()
      silent.dispose()
      const commanded = accounts.register(provider(ID, { quota: usage().source }).value)
      commanded.reportQuota(FIVE_HOUR)
      expect(await quotaOf(accounts)).toEqual({ source: 'command', report: { state: 'pending' } })
    })

    it('runs a usage command only on request, and keeps what it reads', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: AT })
      const { accounts, subprocess } = await registry()
      const quota = usage()
      accounts.register(provider(ID, { quota: quota.source }).value)
      await accounts.list()
      expect(quota.command).not.toHaveBeenCalled()

      subprocess.respond = (process) => { process.reply({ stdout: process.spec.argv.at(-1) === 'usage' ? 'left 70' : 'in' }) }
      const refreshed = await accounts.refreshQuota(ID)
      expect(refreshed).toMatchObject({ id: ID, status: { state: 'signed-in' } })
      expect(refreshed.quota).toEqual({
        source: 'command', report: { state: 'reported', windows: [{ window: 'other', used: 0.3, state: 'ok', observedAt: AT }] },
      })
      expect(quota.read).toHaveBeenCalledWith({ stdout: 'left 70', stderr: '', exitCode: 0 }, AT)
      expect(subprocess.processes.at(-1)!.spec).toMatchObject({ argv: ['/opt/fixture/bin/fixture', 'usage'], cwd: homedir(), graceMs: 50 })
      expect(await quotaOf(accounts)).toEqual(refreshed.quota)

      subprocess.respond = (process) => { process.reply({ stdout: 'no limits' }) }
      expect((await accounts.refreshQuota(ID)).quota).toEqual({ source: 'command', report: { state: 'unreported' } })
    })

    it('joins a usage command that is still running', async () => {
      const { accounts, subprocess } = await registry()
      const quota = usage()
      accounts.register(provider(ID, { quota: quota.source }).value)
      await accounts.list()
      const held = hold(subprocess)
      const first = accounts.refreshQuota(ID)
      const second = accounts.refreshQuota(ID)
      await vi.waitFor(() => { expect(held).toHaveLength(1) })
      held[0]!.reply({ stdout: 'left 10' })
      expect((await first).quota).toEqual((await second).quota)
      expect(quota.command).toHaveBeenCalledTimes(1)
    })

    it('reports nothing, and logs only a reason, when the usage command is missing or fails', async () => {
      const { accounts, subprocess, ctx } = await registry()
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const missing = accounts.register(provider(ID, { quota: usage({ command: () => undefined }).source }).value)
      expect((await accounts.refreshQuota(ID)).quota).toEqual({ source: 'command', report: { state: 'unreported' } })
      expect(warn).not.toHaveBeenCalled()
      missing.dispose()

      // A lookup that finds the CLI in a form it cannot run says so by its code only.
      const scriptOnly = (): never => { throw new AgentAccountError('only C:\\npm\\fixture.cmd', 'AGENT_ACCOUNT_SCRIPT_ONLY') }
      const script = accounts.register(provider(ID, { quota: usage({ command: scriptOnly }).source }).value)
      expect((await accounts.refreshQuota(ID)).quota).toEqual({ source: 'command', report: { state: 'unreported' } })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s usage limit check failed: %s', ID, 'check (AGENT_ACCOUNT_SCRIPT_ONLY)')
      script.dispose()

      const read = (): never => { throw new Error('unexpected person@example.com') }
      accounts.register(provider(ID, { quota: usage({ read }).source }).value)
      expect((await accounts.refreshQuota(ID)).quota).toEqual({ source: 'command', report: { state: 'unreported' } })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s usage limit check failed: %s', ID, 'check (no error code)')

      subprocess.respond = (process) => { process.reply({ exitCode: null, signal: 'SIGKILL' }) }
      expect((await accounts.refreshQuota(ID)).quota).toEqual({ source: 'command', report: { state: 'unreported' } })
      expect(warn).toHaveBeenLastCalledWith('agentAccounts: %s usage limit check failed: %s', ID, 'signal')
    })

    it('logs a lingering usage command under its own name', async () => {
      const { accounts, subprocess, ctx } = await registry({ statusTimeoutMs: 20 })
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      accounts.register(provider(ID, { quota: usage().source }).value)
      await accounts.list()
      subprocess.respond = (process) => { process.lingering = true }
      expect((await accounts.refreshQuota(ID)).quota).toEqual({ source: 'command', report: { state: 'unreported' } })
      subprocess.processes.find(process => process.spec.argv.at(-1) === 'usage')!.lose('lost')
      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalledWith('agentAccounts: %s usage limit command may still run: %s', ID, 'no error code')
      })
      for (const process of subprocess.processes) process.release()
    })

    it('shares a candidate\'s usage command with the registrations of its product, and only the source of its requests', async () => {
      const { accounts, subprocess } = await registry()
      const quota = usage()
      accounts.registerCandidate({ ...provider(CANDIDATE, { quota: quota.source }).value, activations: ACTIVATIONS })
      accounts.register(provider(ID).value)
      expect(await quotaOf(accounts)).toEqual({ source: 'command', report: { state: 'pending' } })
      subprocess.respond = (process) => { process.reply({ stdout: process.spec.argv.at(-1) === 'usage' ? 'left 0' : 'in' }) }
      expect((await accounts.refreshQuota(ID)).quota).toMatchObject({ report: { state: 'reported' } })
      expect(await quotaOf(accounts)).toMatchObject({ report: { windows: [{ used: 1 }] } })

      const other = brandString<AgentCliId>('other')
      const requests = brandString<AgentCliId>('catalog:requests')
      const requestsSource = provider(requests, { product: 'Other CLI', quota: { kind: 'requests' } }).value
      accounts.registerCandidate({ ...requestsSource, activations: ACTIVATIONS })
      const silent = accounts.register(provider(other, { product: 'Other CLI' }).value)
      // The entry says the product's requests report limits, and reports of its own registration never fill it.
      silent.reportQuota(FIVE_HOUR)
      expect(await quotaOf(accounts, other)).toEqual({ source: 'requests', report: { state: 'pending' } })
      await expect(accounts.refreshQuota(other)).rejects.toMatchObject({ code: 'AGENT_ACCOUNT_NO_QUOTA_COMMAND' })
      expect((await accounts.refresh(requests)).quota).toEqual({ source: 'requests', report: { state: 'pending' } })
    })

    it('refuses to run a usage command for an entry that shows none', async () => {
      const { accounts } = await registry()
      await expect(accounts.refreshQuota(brandString<AgentCliId>('missing'))).rejects.toMatchObject({ code: 'AGENT_ACCOUNT_NOT_FOUND' })
      accounts.register(provider().value)
      await expect(accounts.refreshQuota(ID)).rejects.toMatchObject({
        name: 'AgentAccountError', code: 'AGENT_ACCOUNT_NO_QUOTA_COMMAND',
        message: 'agentAccounts: Fixture CLI has no command that reports its usage limits; only its own requests can report them.',
      })
      const requests = brandString<AgentCliId>('requests')
      accounts.register(provider(requests, { product: 'Requests CLI', quota: { kind: 'requests' } }).value)
      await expect(accounts.refreshQuota(requests)).rejects.toMatchObject({ code: 'AGENT_ACCOUNT_NO_QUOTA_COMMAND' })
    })

    it('refuses to run a usage command while the CLI\'s status is not signed in', async () => {
      const { accounts, subprocess } = await registry()
      const quota = usage()
      accounts.register(provider(ID, { quota: quota.source }).value)
      subprocess.respond = (process) => { process.reply({ stdout: 'out' }) }
      await expect(accounts.refreshQuota(ID)).rejects.toMatchObject({
        name: 'AgentAccountError', code: 'AGENT_ACCOUNT_QUOTA_NEEDS_SIGN_IN',
        message: 'agentAccounts: Fixture CLI is not signed in, so its usage command does not run; sign in with '
          + '`fixture auth login` in a terminal and ask again.',
      })
      expect(quota.command).not.toHaveBeenCalled()
      expect(subprocess.processes.map(process => process.spec.argv.at(-1))).toEqual(['status'])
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
