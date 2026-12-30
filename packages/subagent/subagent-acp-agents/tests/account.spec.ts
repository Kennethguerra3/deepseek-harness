import { dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { AcpAgentAccount, type AcpAgentAccountOptions } from '../src/account.ts'
import { ACP_AGENT_NAMES, ACP_AGENTS, type AcpAgentName } from '../src/catalog.ts'
import { locateAgent } from '../src/executable.ts'
import { AcpAgentError } from '../src/failure.ts'

const { signal } = new AbortController()

describe('AcpAgentAccount', () => {
  function account(agent: AcpAgentName, options: Partial<AcpAgentAccountOptions> = {}): AcpAgentAccount {
    return new AcpAgentAccount({
      providerName: 'work', agent, configuredEnv: {}, env: { A: '1' }, graceMs: 250,
      locate: () => Promise.resolve('/bin/cli'), ...options,
    })
  }

  it.each(ACP_AGENT_NAMES)('describes %s and runs only its status command', async (agent) => {
    const { product, loginCommand, configDirVariable, statusArgs } = ACP_AGENTS[agent]
    const registered = account(agent)
    expect(registered).toMatchObject({ id: 'work', product, loginCommand, configDirVariable, customConfigDir: false })
    expect(await registered.statusCommand(signal)).toEqual({ argv: ['/bin/cli', ...statusArgs], env: { A: '1' }, graceMs: 250 })
  })

  it('says when the configured environment moves the folder of the CLI', () => {
    expect(account('grok', { configuredEnv: { GROK_HOME: '/work' } }).customConfigDir).toBe(true)
  })

  it('reads a version as installed, never as signed in', () => {
    const version = account('copilot')
    expect(version.readStatus({ stdout: '1.0.129', stderr: '', exitCode: 0 })).toEqual({ state: 'unverifiable' })
    expect(version.readStatus({ stdout: '', stderr: 'broken', exitCode: 1 })).toEqual({ state: 'unknown' })
  })

  it('has no command while the CLI is not installed, and reports any other lookup failure', async () => {
    const missing = new AcpAgentError('missing', 'ACP_AGENT_NOT_INSTALLED')
    expect(await account('droid', { locate: () => Promise.reject(missing) }).statusCommand(signal)).toBeUndefined()
    const failure = new AcpAgentError('failed', 'ACP_AGENT_LOOKUP_FAILED')
    await expect(account('droid', { locate: () => Promise.reject(failure) }).statusCommand(signal)).rejects.toBe(failure)
  })

  it('knows the missing CLI from the copy of the error that the executable entry bundles', async () => {
    /** Stands for AcpAgentError as `lib/executable.js` bundles it, a class apart from the one of `lib/account.js`. */
    class BundledAcpAgentError extends HarnessError {}
    const missing = new BundledAcpAgentError('missing', 'ACP_AGENT_NOT_INSTALLED')
    expect(missing).not.toBeInstanceOf(AcpAgentError)
    expect(await account('opencode', { locate: () => Promise.reject(missing) }).statusCommand(signal)).toBeUndefined()
    const other = new BundledAcpAgentError('failed', 'ACP_AGENT_LOOKUP_FAILED')
    await expect(account('opencode', { locate: () => Promise.reject(other) }).statusCommand(signal)).rejects.toBe(other)
  })
})

describe('locateAgent', () => {
  /** A subprocess service that finds only the listed `command|PATHEXT` pairs. */
  function finder(files: Record<string, string>) {
    return {
      resolveExecutable: vi.fn((command: string, env?: Readonly<Record<string, string>>) => {
        const found = files[`${command}|${env?.PATHEXT ?? ''}`]
        return found === undefined
          ? Promise.reject(new SubprocessExecutableNotFoundError(command))
          : Promise.resolve(found)
      }),
    }
  }

  const lookup = (agent: AcpAgentName, configured?: string) => ({ agent: ACP_AGENTS[agent], configured, env: { PATH: '/bin' } })

  it('looks the usual or the configured name up on the path of a run', async () => {
    const subprocess = finder({ 'copilot|': '/bin/copilot', 'copilot-next|': '/bin/copilot-next' })
    expect(await locateAgent(subprocess, lookup('copilot'), signal, 'linux')).toBe('/bin/copilot')
    expect(await locateAgent(subprocess, lookup('copilot', 'copilot-next'), signal, 'linux')).toBe('/bin/copilot-next')
    expect(subprocess.resolveExecutable).toHaveBeenCalledWith('copilot', { PATH: '/bin' }, signal)
    await expect(locateAgent(subprocess, lookup('grok'), signal, 'linux')).rejects.toThrow(
      'the Grok Build CLI is not installed where dsh looks for it. Ask the user to install it; do not install it yourself.',
    )
  })

  it('accepts only executables on Windows', async () => {
    const subprocess = finder({ 'grok|.COM;.EXE': '/bin/grok.exe' })
    expect(await locateAgent(subprocess, lookup('grok'), signal, 'win32')).toBe('/bin/grok.exe')
    await expect(locateAgent(subprocess, lookup('droid'), signal, 'win32')).rejects.toMatchObject({ code: 'ACP_AGENT_NOT_INSTALLED' })
  })

  it.each([
    ['opencode', 'node_modules/opencode-ai/bin/opencode.exe'],
    ['copilot', `node_modules/@github/copilot/node_modules/@github/copilot-win32-${process.arch}/copilot.exe`],
  ] as const)('finds the executable inside an npm installation of %s on Windows', async (agent, path) => {
    const script = join('/npm', `${agent}.cmd`)
    const inside = join(dirname(script), path)
    const files = { [`${agent}|.CMD`]: script, [`${inside}|`]: inside }
    expect(await locateAgent(finder(files), lookup(agent), signal, 'win32')).toBe(inside)
    for (const [subprocess, configured] of [[finder({}), undefined], [finder(files), agent]] as const) {
      await expect(locateAgent(subprocess, lookup(agent, configured), signal, 'win32'))
        .rejects.toMatchObject({ code: 'ACP_AGENT_NOT_INSTALLED' })
    }
  })

  it.each(['/tools/grok.cmd', 'grok.cmd'])(
    'refuses the script %s, which dsh cannot start on Windows', async (configured) => {
      const subprocess = finder({ [`${configured}|.COM;.EXE`]: '/tools/grok.cmd' })
      await expect(locateAgent(subprocess, lookup('grok', configured), signal, 'win32')).rejects.toMatchObject({
        code: 'ACP_AGENT_NOT_EXECUTABLE', message: expect.stringContaining('Ask the user to correct `executable`') as string,
      })
    },
  )

  it.each<[NodeJS.Platform, Record<string, string>, string, string | undefined]>([
    ['win32', { Path: String.raw`.;C:\npm;;bin;D:\tools` }, '', String.raw`C:\npm;D:\tools`],
    ['linux', { PATH: '.:/npm::bin:/tools', Path: '/other' }, '', '/npm:/tools'],
    ['linux', {}, '/usr/bin:relative', '/usr/bin'],
    ['linux', {}, 'relative:', undefined],
    ['win32', { PATH: '.' }, String.raw`C:\npm`, undefined],
  ])('searches on %s only the absolute folders of %o, or of the path %s of dsh', async (platform, env, inherited, path) => {
    for (const name of Object.keys(process.env)) if (name.toUpperCase() === 'PATH') vi.stubEnv(name, undefined)
    vi.stubEnv('PATH', inherited)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const subprocess = finder({})
    await expect(locateAgent(subprocess, { agent: ACP_AGENTS.grok, configured: undefined, env }, signal, platform))
      .rejects.toMatchObject({ code: 'ACP_AGENT_NOT_INSTALLED' })
    expect(subprocess.resolveExecutable.mock.calls.map(([, searched]) => searched?.PATH)).toEqual(path === undefined ? [] : [path])
  })

  it('needs no path for an absolute executable, and searches nothing when dsh has none', async () => {
    for (const name of Object.keys(process.env)) if (name.toUpperCase() === 'PATH') vi.stubEnv(name, undefined)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const subprocess = finder({ '/tools/grok|': '/tools/grok' })
    const find = (configured?: string) => locateAgent(subprocess, { agent: ACP_AGENTS.grok, configured, env: {} }, signal, 'linux')
    expect(await find('/tools/grok')).toBe('/tools/grok')
    subprocess.resolveExecutable.mockClear()
    await expect(find()).rejects.toMatchObject({ code: 'ACP_AGENT_NOT_INSTALLED' })
    expect(subprocess.resolveExecutable).not.toHaveBeenCalled()
  })

  it('keeps the reason of a failed lookup for the Host, and a cancellation as it is', async () => {
    const failure = new Error('PATH is unreadable: /home/person')
    const subprocess = { resolveExecutable: () => Promise.reject(failure) }
    const error = await locateAgent(subprocess, lookup('grok'), signal, 'linux').catch((reason: unknown) => reason)
    expect(error).toMatchObject({
      code: 'ACP_AGENT_LOOKUP_FAILED', message: 'subagent-acp-agents: the lookup of the Grok Build CLI failed.', cause: failure,
    })
    const reason = new Error('stop')
    await expect(locateAgent(subprocess, lookup('grok'), AbortSignal.abort(reason), 'linux')).rejects.toBe(reason)
  })
})
