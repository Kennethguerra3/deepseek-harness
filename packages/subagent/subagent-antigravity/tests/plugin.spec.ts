import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import AgentAccounts, { AgentAccountError } from '@deepseek-ai/dsh-agent-accounts'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { ScriptedSubprocess, type ScriptedReply } from '../../agent-accounts/tests/scripted-subprocess.ts'
import { externalTestParent } from '../../subagent/tests/external-activation-helpers.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { AntigravityRunError } from '../src/failure.ts'
import { ANTIGRAVITY_STATUS_ARGS, AntigravityAccount, readAntigravityStatus } from '../src/account.ts'
import * as antigravity from '../src/index.ts'
import { headlessArguments } from '../src/run.ts'
import { INIT, result, ScriptedCli } from './scripted-cli.ts'

const SIGNED_IN: ScriptedReply = { stdout: 'Signed in as someone@example.com (Google OAuth).\n', exitCode: 0 }
const SIGNED_OUT: ScriptedReply = { stderr: "not signed in; run 'agy login' to sign in\n", exitCode: 1 }

describe('readAntigravityStatus', () => {
  it('classifies a sign-in without any account detail', () => {
    expect(readAntigravityStatus({ stdout: SIGNED_IN.stdout!, stderr: '', exitCode: 0 })).toEqual({ state: 'signed-in', method: 'subscription' })
    expect(readAntigravityStatus({ stdout: 'Signed in as a@b.c (Workforce).\n', stderr: '', exitCode: 0 })).toEqual({ state: 'signed-in' })
    expect(readAntigravityStatus({ stdout: '', stderr: SIGNED_OUT.stderr!, exitCode: 1 })).toEqual({ state: 'signed-out' })
  })

  it('reads anything it does not recognize as unknown', () => {
    for (const [stdout, exitCode] of [['Signed in as a@b.c (Google OAuth).', 1], ['not signed in', 0], ['', 0], ['', 1], ['not signed in', null]] as const) {
      expect(readAntigravityStatus({ stdout, stderr: '', exitCode })).toEqual({ state: 'unknown' })
    }
  })
})

describe('AntigravityAccount', () => {
  const { signal } = new AbortController()

  it('runs only the read-only status form of the login command, on the CLI a run would start', async () => {
    const locate = vi.fn(() => Promise.resolve('/bin/agy'))
    const account = new AntigravityAccount('agy-work', locate, { A: '1' }, 250)
    expect(account).toMatchObject({ id: 'agy-work', product: 'Antigravity', loginCommand: 'agy login', customConfigDir: false })
    expect(ANTIGRAVITY_STATUS_ARGS).toEqual(['login', '--status'])
    expect(await account.statusCommand(signal)).toEqual({ argv: ['/bin/agy', 'login', '--status'], env: { A: '1' }, graceMs: 250 })
    expect(locate).toHaveBeenCalledWith(signal)
  })

  it('has no command while the CLI is not installed, and reports any other lookup failure', async () => {
    const failing = (error: Error) => new AntigravityAccount('agy', () => Promise.reject(error), {}, 250).statusCommand(signal)
    expect(await failing(new AntigravityRunError({ stage: 'initialize', category: 'executable-not-found' }))).toBeUndefined()
    const failure = new AntigravityRunError({ stage: 'initialize', category: 'process-start' })
    await expect(failing(failure)).rejects.toBe(failure)
  })
})

describe('the plugin', () => {
  async function harness(reply: ScriptedReply, options: { config?: Partial<antigravity.Config>; accounts?: boolean } = {}) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(ScriptedSubprocess)
    const subprocess = ctx.get('subprocess') as ScriptedSubprocess
    subprocess.respond = (process) => { process.reply(reply) }
    const statusSpawn = subprocess.spawn.bind(subprocess)
    const runs: ScriptedCli[] = []
    let onRun = (_cli: ScriptedCli): void => {}
    const spawn = vi.spyOn(subprocess, 'spawn').mockImplementation(((spec) => {
      if (spec.argv.includes('--status')) return statusSpawn(spec)
      const cli = new ScriptedCli(spec)
      runs.push(cli)
      onRun(cli)
      return cli
    }) as typeof subprocess.spawn)
    const resolve = vi.spyOn(subprocess, 'resolveExecutable').mockImplementation(command => Promise.resolve(`/bin/${command}`))
    if (options.accounts !== false) await ctx.plugin(AgentAccounts, {})
    const fiber = await ctx.plugin(antigravity, options.config ?? {})
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const provider = ctx.subagents.getProvider(options.config?.providerName ?? 'antigravity')!
    const start = async (signal = new AbortController().signal, cwd = process.cwd()) => provider.start!({
      prompt: [{ type: 'text', text: 'do the task' }], parent: await externalTestParent(ctx), signal, cwd,
    })
    const argv = () => spawn.mock.calls.map(([spec]) => spec.argv)
    return { ctx, fiber, provider, start, argv, runs, resolve, warn, script: (act: typeof onRun) => { onRun = act } }
  }

  it('registers the provider and its CLI until it unloads', async () => {
    const { ctx, fiber, provider, argv } = await harness(SIGNED_IN)
    expect(provider).toMatchObject({ name: 'antigravity', inheritsParentContext: false, capabilities: { agentOptions: false } })
    expect(await ctx.agentAccounts.list()).toEqual({
      accounts: [{
        id: 'antigravity', product: 'Antigravity', loginCommand: 'agy login', configDirVariable: 'HOME', customConfigDir: false,
        status: { state: 'signed-in', method: 'subscription' },
      }],
    })
    expect(argv()).toEqual([['/bin/agy', 'login', '--status']])
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
    expect(ctx.subagents.getProvider('antigravity')).toBeUndefined()
  })

  it('runs the located CLI with the configured model, mode, and environment', async () => {
    const config = { providerName: 'agy-edits', executable: 'agy-next', model: 'gemini-helium-low', mode: 'accept-edits', env: { A: '1' }, disposeGraceMs: 40 } as const
    const { start, runs, resolve, script } = await harness(SIGNED_IN, { config })
    script((cli) => { cli.print(INIT, result({ status: 'SUCCESS', response: 'done' })) })
    const run = await start()
    expect(await run.result).toMatchObject({ stopReason: 'completed' })
    expect(resolve).toHaveBeenCalledWith('agy-next', { A: '1' }, expect.any(AbortSignal))
    expect(runs[0]!.spec).toMatchObject({
      argv: ['/bin/agy-next', ...headlessArguments(config)], cwd: process.cwd(), env: { A: '1' }, graceMs: 40,
    })
    await run.dispose()
  })

  it('rejects a mode the CLI would ignore', () => {
    expect(() => antigravity.Config({ mode: 'plan' as antigravity.Config['mode'] & string })).toThrow()
  })

  it('rejects a model that could be read as a command-line option', () => {
    for (const model of ['--dangerously-skip-permissions', '-p', '', ' x', 'a\n--mode=auto', 'a=b']) {
      expect(() => antigravity.Config({ model }), model).toThrow()
    }
    for (const model of ['gemini-helium-low', 'Gemini Helium (High)', 'models/x:1.5_a']) expect(antigravity.Config({ model }).model).toBe(model)
  })

  it('refuses the id of the Claude Code model route', async () => {
    const { ctx } = await harness(SIGNED_IN)
    await expect(ctx.plugin(antigravity, { providerName: 'llm-claude-code' })).rejects.toThrow('providerName must not be "llm-claude-code"')
    expect(ctx.subagents.getProvider('llm-claude-code')).toBeUndefined()
  })

  it('is read-only by default and ends a CLI whose own settings approve everything', async () => {
    const { start, runs, script, argv } = await harness(SIGNED_IN)
    script((cli) => { cli.print({ event: 'init', init: { permission_mode: 'always-proceed' } }) })
    await expect(start()).rejects.toMatchObject({ code: 'ANTIGRAVITY_RUN_FAILED', facts: { category: 'permission-mode' } })
    expect(runs[0]!.spec.argv.join(' ')).toContain('"deny":["write_file(*)","command(*)","unsandboxed(*)","mcp(*)","execute_url(*)","read_url(*)"]')
    expect(runs[0]!.terminations).toBeGreaterThan(0)
    expect(argv()).toHaveLength(1)
  })

  it('fails a run whose output exceeds the configured limits', async () => {
    const { start, script } = await harness(SIGNED_IN, { config: { maxEventLength: 200, maxAnswerLength: 5 } })
    script((cli) => { cli.print(INIT, result({ status: 'SUCCESS', response: 'too long' })) })
    expect(await (await start()).result).toMatchObject({ stopReason: 'error', diagnostic: expect.stringContaining('category: output-limit') as string })
  })

  it('logs a failure of a published run', async () => {
    const { start, warn, script } = await harness(SIGNED_IN)
    script((cli) => { cli.print(INIT, result({ status: 'ERROR', error: 'quota' })) })
    const run = await start()
    expect(await run.result).toMatchObject({ stopReason: 'error' })
    expect(warn).toHaveBeenCalledWith('subagent-antigravity "antigravity": run failed (error): %o', expect.objectContaining({ cause: 'quota' }))
  })

  it('explains a refused start while the CLI is signed out, and keeps it otherwise', async () => {
    const refuse = (cli: ScriptedCli): void => { cli.print(result({ status: 'ERROR', error: 'authentication required' })) }
    const out = await harness(SIGNED_OUT)
    out.script(refuse)
    const explained = await out.start().catch((error: unknown) => error)
    expect(explained).toBeInstanceOf(AgentAccountError)
    expect(String(explained)).toContain('Antigravity is not signed in. Ask the user to sign in with `agy login` in a terminal')
    for (const options of [{}, { accounts: false }]) {
      const kept = await harness(SIGNED_IN, options)
      kept.script(refuse)
      await expect(kept.start()).rejects.toMatchObject({ code: 'ANTIGRAVITY_RUN_FAILED', cause: 'authentication required' })
    }
  })

  it('names a CLI that is not installed, without a status check', async () => {
    const { start, resolve, argv } = await harness(SIGNED_OUT)
    resolve.mockRejectedValueOnce(new SubprocessExecutableNotFoundError('agy was not found on PATH'))
    await expect(start()).rejects.toThrow('stage: initialize; category: executable-not-found')
    resolve.mockRejectedValueOnce(new Error('lookup failed'))
    await expect(start()).rejects.toThrow('stage: initialize; category: process-start')
    expect(argv()).toEqual([])
  })

  it('leaves a cancellation and an unusable directory as they are', async () => {
    const { start, resolve, warn } = await harness(SIGNED_OUT)
    const reason = new Error('stop')
    resolve.mockRejectedValueOnce(new Error('aborted'))
    await expect(start(AbortSignal.abort(reason))).rejects.toBe(reason)
    await expect(start(undefined, 'relative')).rejects.toMatchObject({ code: 'INVALID_CWD' })
    expect(warn).not.toHaveBeenCalled()
  })
})
