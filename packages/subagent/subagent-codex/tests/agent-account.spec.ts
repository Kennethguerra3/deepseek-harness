/**
 * The Codex CLI's sign-in status: `login status` reduced to the sign-in method it names, and a failed start explained
 * with the sign-in command while the CLI reports no sign-in. A failed turn is explained in `subagent-codex.spec.ts`,
 * which owns the app-server protocol fixture.
 */

import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import AgentAccounts, { AgentAccountError } from '@deepseek-ai/dsh-agent-accounts'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { ScriptedSubprocess, type ScriptedReply } from '../../agent-accounts/tests/scripted-subprocess.ts'
import { externalTestParent } from '../../subagent/tests/external-activation-helpers.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import * as codex from '../src/index.ts'
import {
  CODEX_HOME_VARIABLE, CODEX_LOGIN_COMMAND, CODEX_STATUS_ARGS, CodexAccount, readCodexStatus, setsCodexHome,
} from '../src/account.ts'
import { codexAppServerArgv, codexArgv, isCodexRunFailure } from '../src/run.ts'

beforeEach(() => { vi.stubEnv(CODEX_HOME_VARIABLE, undefined) })
afterEach(() => { vi.unstubAllEnvs() })

const SIGNED_OUT: ScriptedReply = { stderr: 'Not logged in\n', exitCode: 1 }
const SIGNED_OUT_MESSAGE = 'Codex is not signed in. Ask the user to sign in with `codex login` in a terminal; '
  + 'do not run it yourself. Subagent runs have `CODEX_HOME` set, so the sign-in must use the same value.'

describe('readCodexStatus', () => {
  it('names the sign-in method from either stream and never quotes the output', () => {
    expect(readCodexStatus({ stdout: 'Logged in using ChatGPT\n', stderr: '', exitCode: 0 }))
      .toEqual({ state: 'signed-in', method: 'subscription' })
    expect(readCodexStatus({ stdout: '', stderr: 'Logged in using an API key - sk-proj-***ABCDE\n', exitCode: 0 }))
      .toEqual({ state: 'signed-in', method: 'api-key' })
    expect(readCodexStatus({ stdout: 'Logged in using a device\n', stderr: '', exitCode: 0 }))
      .toEqual({ state: 'signed-in' })
    expect(readCodexStatus({ stdout: '', stderr: 'Not logged in\n', exitCode: 1 })).toEqual({ state: 'signed-out' })
  })

  it('reads anything it does not recognize as unknown', () => {
    expect(readCodexStatus({ stdout: 'Not logged in\n', stderr: '', exitCode: 0 })).toEqual({ state: 'unknown' })
    expect(readCodexStatus({ stdout: '', stderr: 'Error loading config.toml\n', exitCode: 1 }))
      .toEqual({ state: 'unknown' })
    expect(readCodexStatus({ stdout: 'Logged in using ChatGPT\n', stderr: '', exitCode: null }))
      .toEqual({ state: 'unknown' })
    expect(readCodexStatus({ stdout: 'Login state: fine\n', stderr: '', exitCode: 0 })).toEqual({ state: 'unknown' })
  })
})

describe('CodexAccount', () => {
  it('builds the fixed read-only status command through the package-local wrapper', () => {
    const account = new CodexAccount('codex-work', { CODEX_HOME: '/work' }, 250)
    expect(account).toMatchObject({
      id: 'codex-work', product: 'Codex', loginCommand: CODEX_LOGIN_COMMAND, configDirVariable: 'CODEX_HOME',
      customConfigDir: true,
    })
    expect(CODEX_STATUS_ARGS).toEqual(['login', 'status'])
    expect(account.statusCommand()).toEqual({
      argv: codexArgv(['login', 'status']), env: { CODEX_HOME: '/work' }, graceMs: 250,
    })
    expect(account.statusCommand().argv.slice(0, 1)).toEqual([process.execPath])
    expect(codexAppServerArgv()).toEqual(codexArgv(['app-server', '--stdio']))
    expect(account.readStatus({ stdout: 'Not logged in', stderr: '', exitCode: 1 })).toEqual({ state: 'signed-out' })
  })

  it('reports a Codex home set by the provider or the parent environment, in any letter case', () => {
    expect(setsCodexHome({})).toBe(false)
    expect(setsCodexHome({ CODEX_HOME: '' })).toBe(false)
    expect(setsCodexHome({ codex_home: '/work' })).toBe(true)
    vi.stubEnv(CODEX_HOME_VARIABLE, '/inherited')
    expect(new CodexAccount('codex', {}, 250).customConfigDir).toBe(true)
  })
})

describe('the provider and ctx.agentAccounts', () => {
  async function harness(reply: ScriptedReply, accounts = true) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(ScriptedSubprocess)
    const subprocess = ctx.get('subprocess') as ScriptedSubprocess
    subprocess.respond = (process) => { process.reply(reply) }
    const scriptedSpawn = subprocess.spawn.bind(subprocess)
    const spawn = vi.spyOn(subprocess, 'spawn').mockImplementation((spec) => {
      if (spec.argv.includes('app-server')) throw new Error('the app-server stops here')
      return scriptedSpawn(spec)
    })
    const registry = accounts ? ctx.plugin(AgentAccounts, {}) : undefined
    await registry?.await()
    const fiber = await ctx.plugin(codex, { providerName: 'codex-work', env: { CODEX_HOME: '/work' } })
    const provider = ctx.subagents.getProvider('codex-work')!
    const start = async (text = 'do the task') => provider.start!({
      prompt: [{ type: 'text', text }],
      parent: await externalTestParent(ctx),
      signal: new AbortController().signal,
      cwd: process.cwd(),
    })
    const argv = () => spawn.mock.calls.map(([spec]) => spec.argv)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    return { ctx, fiber, registry, start, argv, warn }
  }

  it('registers the CLI under the provider name with the provider environment, until the plugin unloads', async () => {
    const { ctx, fiber, argv } = await harness({ stdout: 'Logged in using ChatGPT\n', exitCode: 0 })
    expect(await ctx.agentAccounts.list()).toEqual({
      accounts: [{
        id: 'codex-work', product: 'Codex', loginCommand: 'codex login', configDirVariable: 'CODEX_HOME',
        customConfigDir: true, status: { state: 'signed-in', method: 'subscription' },
      }],
    })
    expect(argv()).toEqual([codexArgv(['login', 'status'])])
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
  })

  it('starts the app-server first and explains its failure while the CLI is signed out', async () => {
    const { start, argv, warn } = await harness(SIGNED_OUT)
    const refused = await start().then(() => undefined, (error: unknown) => error)
    if (!(refused instanceof AgentAccountError)) return expect.unreachable('expected AgentAccountError')
    expect(refused.code).toBe('AGENT_ACCOUNT_SIGNED_OUT')
    if (!isCodexRunFailure(refused.cause)) return expect.unreachable('expected the startup failure as the cause')
    expect(refused.cause.message).toContain('stage: initialize')
    expect(refused.message).toBe(`${SIGNED_OUT_MESSAGE}\n${refused.cause.message}`)
    // The raw spawn error stays out of the message and in the Host log's cause chain.
    expect(refused.message).not.toContain('the app-server stops here')
    expect(refused.cause.cause).toMatchObject({ message: 'the app-server stops here' })
    expect(warn).toHaveBeenCalledWith('subagent-codex "codex-work": child start failed: %o', refused.cause)
    expect(argv()).toEqual([codexAppServerArgv(), codexArgv(['login', 'status'])])
  })

  it('keeps the original failure while the CLI is signed in or its status is unknown', async () => {
    for (const reply of [{ stdout: 'Logged in using an API key - sk-***\n', exitCode: 0 }, { stdout: 'garbled' }]) {
      const { start, argv } = await harness(reply)
      await expect(start()).rejects.toThrow('stage: initialize; category: unknown')
      expect(argv()).toEqual([codexAppServerArgv(), codexArgv(['login', 'status'])])
    }
  })

  it('does not check for a rejected task, without the registry, or after the registry unloads', async () => {
    const withRegistry = await harness(SIGNED_OUT)
    await expect(withRegistry.start(' ')).rejects.toThrow('the one-shot task must not be empty')
    expect(withRegistry.argv()).toEqual([])

    const without = await harness(SIGNED_OUT, false)
    await expect(without.start()).rejects.toThrow('stage: initialize; category: unknown')
    expect(without.argv()).toEqual([codexAppServerArgv()])

    const unloaded = await harness(SIGNED_OUT)
    await unloaded.registry!.dispose()
    await expect(unloaded.start()).rejects.toThrow('stage: initialize; category: unknown')
    expect(unloaded.argv()).toEqual([codexAppServerArgv()])
  })
})
