import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import AgentAccounts from '@deepseek-ai/dsh-agent-accounts'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SubprocessExecutableNotFoundError, type SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { spawnSubprocess } from '@deepseek-ai/dsh-subprocess-local/src/spawn.ts'
import { ScriptedSubprocess } from '../../agent-accounts/tests/scripted-subprocess.ts'
import { externalTestParent } from '../../subagent/tests/external-activation-helpers.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { ACP_AGENT_NAMES, ACP_AGENTS, type AcpAgentName } from '../src/catalog.ts'
import * as copilot from '../src/copilot.ts'
import * as droid from '../src/droid.ts'
import * as grok from '../src/grok.ts'
import * as opencode from '../src/opencode.ts'
import type { AcpAgentConfig } from '../src/provider.ts'

/** The provider and its CLI's registration, with runs answered by the scripted ACP server in a real process. */

const mockServer = fileURLToPath(new URL('../../subagent-acp/tests/mock-acp-server.ts', import.meta.url))

const entries = { copilot, grok, droid, opencode }

async function harness(agent: AcpAgentName, config: Partial<AcpAgentConfig> = {}, accounts = true) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(ScriptedSubprocess)
  const subprocess = ctx.get('subprocess') as ScriptedSubprocess
  const statusArgs = ACP_AGENTS[agent].statusArgs.join(' ')
  const answerStatus = subprocess.spawn.bind(subprocess)
  const runs: SubprocessSpawnSpec[] = []
  vi.spyOn(subprocess, 'spawn').mockImplementation(((spec) => {
    if (spec.argv.slice(1).join(' ') === statusArgs) return answerStatus(spec)
    runs.push(spec)
    return spawnSubprocess({ ...spec, argv: [process.execPath, mockServer] })
  }) as typeof subprocess.spawn)
  const resolve = vi.spyOn(subprocess, 'resolveExecutable').mockImplementation(command => Promise.resolve(`/bin/${command}.exe`))
  if (accounts) await ctx.plugin(AgentAccounts, {})
  const fiber = await ctx.plugin(entries[agent], config)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const provider = ctx.subagents.getProvider(config.providerName ?? agent)!
  const start = async (cwd = process.cwd()) => {
    const run = await provider.start!({
      prompt: [{ type: 'text', text: 'do the task' }], parent: await externalTestParent(ctx),
      signal: new AbortController().signal, cwd,
    })
    onTestFinished(() => run.dispose())
    return run
  }
  return { ctx, fiber, provider, start, runs, resolve, warn }
}

const READ_ONLY_MODE = JSON.stringify([{
  id: 'mode', name: 'Mode', type: 'select', currentValue: 'dsh-read-only', options: [{ value: 'dsh-read-only', name: 'dsh' }],
}])

describe('the plugin', () => {
  it('registers a provider and its CLI until it unloads', async () => {
    const { ctx, fiber, provider } = await harness('copilot')
    expect(provider).toMatchObject({ name: 'copilot', inheritsParentContext: false, capabilities: { agentOptions: false } })
    expect(await ctx.agentAccounts.list()).toEqual({
      accounts: [{
        id: 'copilot', product: 'GitHub Copilot', loginCommand: 'copilot login', configDirVariable: 'COPILOT_HOME',
        customConfigDir: false, status: { state: 'unverifiable' },
      }],
    })
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
    expect(ctx.subagents.getProvider('copilot')).toBeUndefined()
  })

  it('lists a CLI that is not installed as such', async () => {
    const { ctx, resolve } = await harness('droid')
    resolve.mockRejectedValue(new SubprocessExecutableNotFoundError('droid'))
    expect((await ctx.agentAccounts.list()).accounts[0]!.status).toEqual({ state: 'not-installed' })
  })

  it.each(ACP_AGENT_NAMES)('runs %s with its fixed command line in the Session workspace', async (agent) => {
    const env = { MOCK_TEXT: 'answer', MOCK_CONFIG_OPTIONS: READ_ONLY_MODE }
    const { start, runs } = await harness(agent, { env }, false)
    expect(await (await start()).result).toEqual({ output: [{ type: 'text', text: 'answer' }], stopReason: 'completed' })
    const { args, env: fixed } = ACP_AGENTS[agent].launch(undefined)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ cwd: process.cwd(), env: { ...env, ...fixed } })
    expect(runs[0]!.argv.slice(1)).toEqual(args)
    expect(runs[0]!.argv[0]).toContain(ACP_AGENTS[agent].executable)
    expect(Object.keys(runs[0]!.env!)).not.toContain('COPILOT_ALLOW_ALL')
  })

  it.each([
    ['copilot', 'COPILOT_ALLOW_ALL', 'false', 'GitHub Copilot'],
    ['copilot', 'COPILOT_ASSISTED_APPROVAL', 'true', 'GitHub Copilot'],
    ['opencode', 'OPENCODE_CONFIG', 'opencode.json', 'OpenCode'],
    ['opencode', 'OPENCODE_CONFIG', '/home/person/opencode.json', 'OpenCode'],
    ['opencode', 'OPENCODE_CONFIG_DIR', '', 'OpenCode'],
    ['opencode', 'OPENCODE_CONFIG_DIR', '/home/person/opencode', 'OpenCode'],
    ['opencode', 'OPENCODE_TEST_MANAGED_CONFIG_DIR', '', 'OpenCode'],
    ['opencode', 'OPENCODE_TEST_MANAGED_CONFIG_DIR', '/home/person/managed', 'OpenCode'],
  ] as const)('starts no %s that would inherit %s=%s', async (agent, name, value, product) => {
    const { start, resolve } = await harness(agent, {}, false)
    vi.stubEnv(name, value)
    onTestFinished(() => { vi.unstubAllEnvs() })
    await expect(start()).rejects.toMatchObject({
      code: 'ACP_AGENT_UNSAFE_ENVIRONMENT',
      message: `subagent-acp-agents: dsh's environment sets ${name}, which can let ${product} do more than read. `
        + 'Ask the user to remove it and restart dsh; do not change it yourself.',
    })
    expect(resolve).not.toHaveBeenCalled()
    expect(process.env[name]).toBe(value)
  })

  it('starts a CLI whose environment holds only the variables of another CLI', async () => {
    vi.stubEnv('COPILOT_ALLOW_ALL', 'true')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const { start } = await harness('opencode', { env: { MOCK_CONFIG_OPTIONS: READ_ONLY_MODE } }, false)
    expect(await (await start()).result).toMatchObject({ stopReason: 'completed' })
  })

  it('applies the configured name, executable, model, and graces', async () => {
    const { start, runs, resolve } = await harness('grok', {
      providerName: 'grok-work', executable: 'grok-next', model: 'grok-code', disposeGraceMs: 40,
    }, false)
    await (await start()).result
    expect(resolve).toHaveBeenCalledWith('grok-next', expect.anything(), expect.any(AbortSignal))
    expect(runs[0]).toMatchObject({ graceMs: 40 })
    expect(runs[0]!.argv).toContain('--model=grok-code')
  })

  it('denies every permission the CLI asks for', async () => {
    const { start } = await harness('copilot', { env: { MOCK_PERMISSION: '1', MOCK_TOOL_KIND: 'edit' } }, false)
    expect(await (await start()).result).toMatchObject({
      stopReason: 'aborted', diagnostic: 'ACP unattended decision (policy: reject; request: edit; decision: denied)',
    })
  })

  it('ends a run whose CLI uses a tool that does more than read, and logs it', async () => {
    const MOCK_UPDATES = JSON.stringify([
      { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'rm', kind: 'execute', status: 'in_progress' },
    ])
    const failure = 'Subagent failure (provider: Factory Droid; stage: prompt; category: forbidden-tool; tool kind: execute)'
    const { start, warn } = await harness('droid', { env: { MOCK_UPDATES, MOCK_HANG: '1' } }, false)
    expect(await (await start()).result).toMatchObject({
      stopReason: 'error',
      diagnostic: failure,
    })
    expect(warn).toHaveBeenCalledWith(`subagent-acp-agents "droid": run failed (error): subagent-acp: ${failure}`)
  })

  it.each([
    ['refuses the task with its own text', { MOCK_AUTH_REQUIRED: 'prompt', MOCK_ERROR_TEXT: 'someone@example.com' }, 'category: authentication', '(code: -32000)'],
    ['sends a tool call dsh cannot read', { MOCK_UPDATES: '[{"sessionUpdate":"tool_call","toolCallId":"someone@example.com"}]', MOCK_HANG: '1' }, 'category: protocol', ''],
  ])('logs no text of a CLI that %s', async (_case, env, category, code) => {
    const { start, warn, runs } = await harness('copilot', { env }, false)
    expect(await (await start()).result).toMatchObject({ stopReason: 'error', diagnostic: expect.stringContaining(category) as string })
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]).toEqual([expect.stringContaining(category)])
    expect(String(warn.mock.calls[0]![0])).toContain(code)
    expect(String(warn.mock.calls[0]![0])).not.toContain('someone@example.com')
    expect(runs[0]!.stdio).toEqual({ stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1_024 } })
  })

  it('logs the operating system code of a CLI that does not start, without its path', async () => {
    const { ctx, start, warn } = await harness('copilot', {}, false)
    vi.spyOn(ctx.subprocess, 'spawn').mockImplementation(() => {
      throw Object.assign(new Error('spawn C:/Users/someone/copilot.exe EACCES'), { code: 'EACCES' })
    })
    await expect(start()).rejects.toThrow('stage: process; category: process-start')
    expect(warn).toHaveBeenCalledWith('subagent-acp-agents "copilot": run failed (error): '
      + 'subagent-acp: Subagent failure (provider: GitHub Copilot; stage: process; category: process-start) (code: EACCES)')
  })

  it('refuses an OpenCode that did not take the read-only agent', async () => {
    const { start } = await harness('opencode', {}, false)
    await expect(start()).rejects.toThrow('provider: OpenCode; stage: new-session; category: session-config')
  })

  it('names the sign-in command when the CLI asks for one', async () => {
    const { start } = await harness('grok', { env: { MOCK_AUTH_REQUIRED: 'session' } })
    await expect(start()).rejects.toThrow(
      'category: authentication). Ask the user to sign in with `grok login` in a terminal; do not run it yourself.',
    )
  })

  it('bounds what one run may send', async () => {
    const { start } = await harness('copilot', { maxOutputLength: 3, env: { MOCK_TEXT: 'long' } }, false)
    expect(await (await start()).result).toMatchObject({ diagnostic: expect.stringContaining('category: output-limit') as string })
  })

  it('leaves an unusable directory as it is, before looking for the CLI', async () => {
    const { start, resolve } = await harness('copilot', {}, false)
    await expect(start('relative')).rejects.toMatchObject({ code: 'INVALID_CWD' })
    expect(resolve).not.toHaveBeenCalled()
  })
})

describe('the configuration', () => {
  it.each(Object.entries(entries))('of %s has no field for the CLI, its arguments, or its permissions', (agent, entry) => {
    expect(entry.name).toBe(`subagent-${agent}`)
    expect(Object.keys(entry.Config({})).sort()).toEqual([
      'disposeEofGraceMs', 'disposeGraceMs', 'env', 'maxMessageBytes', 'maxOutputLength',
    ])
  })

  it('rejects a model that could be read as an option, and any model for Factory Droid', () => {
    for (const model of ['--allow-all-tools', '-p', '', ' x', 'a b', 'a=b', 'a\n--yolo']) {
      expect(() => copilot.Config({ model }), model).toThrow()
    }
    expect(opencode.Config({ model: 'anthropic/claude-4.5:x_1' }).model).toBe('anthropic/claude-4.5:x_1')
    const withModel: Partial<AcpAgentConfig> = { model: 'auto' }
    expect(() => droid.Config(withModel)).toThrow()
  })

  it.each(ACP_AGENT_NAMES.flatMap(agent => (
    Object.keys(ACP_AGENTS[agent].launch(undefined).env).flatMap(key => [[agent, key], [agent, key.toLowerCase()]] as const)
  )))('of %s refuses to replace %s', async (agent, key) => {
    const { ctx } = await harness('droid', {}, false)
    await expect(ctx.plugin(entries[agent], { env: { [key]: '0' } }))
      .rejects.toThrow(`env must not set ${key}, which keeps ${ACP_AGENTS[agent].product} read-only`)
  })

  it.each(ACP_AGENT_NAMES)('lists the unsafe variables of %s in upper case, as the check compares them', (agent) => {
    for (const name of ACP_AGENTS[agent].unsafeVariables) expect(name).toBe(name.toUpperCase())
  })

  it.each([
    ['copilot', 'copilot_allow_all', 'false', 'GitHub Copilot'],
    ['copilot', 'Copilot_Assisted_Approval', '1', 'GitHub Copilot'],
    ['opencode', 'OPENCODE_CONFIG', './opencode.json', 'OpenCode'],
    ['opencode', 'opencode_config_dir', '/home/person/opencode', 'OpenCode'],
    ['opencode', 'opencode_test_managed_config_dir', '', 'OpenCode'],
    ['opencode', 'OPENCODE_TEST_MANAGED_CONFIG_DIR', '/home/person/managed', 'OpenCode'],
  ] as const)('of %s refuses %s=%s, which widens what it may do', async (agent, name, value, product) => {
    const { ctx } = await harness('droid', {}, false)
    await expect(ctx.plugin(entries[agent], { env: { [name]: value } }))
      .rejects.toThrow(`env must not set ${name}, which can let ${product} do more than read`)
  })

  it('refuses the name of the Claude Code model route', async () => {
    const { ctx } = await harness('grok', {}, false)
    await expect(ctx.plugin(copilot, { providerName: 'llm-claude-code' })).rejects.toThrow('providerName must not be "llm-claude-code"')
  })
})
