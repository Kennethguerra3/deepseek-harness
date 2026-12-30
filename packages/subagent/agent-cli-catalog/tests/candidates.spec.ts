/**
 * The catalog's candidates: the exact read-only status command of each CLI, the CLI it finds, the bundles and rows that
 * turn it on, and its status. No CLI runs: lookups and commands go to a scripted subprocess service.
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentCliCandidate, AgentCliQuotaCommand, AgentCliStatusCommand } from '@deepseek-ai/dsh-agent-accounts'
import { ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { ACP_AGENTS } from '@deepseek-ai/dsh-subagent-acp-agents/catalog'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { agentCliCandidates, CATALOG_BUNDLES, type CatalogOptions } from '../src/candidates.ts'
import { findOnPath, locateCodex, type PathLookup } from '../src/locate.ts'

afterEach(() => { vi.unstubAllEnvs() })

const { signal } = new AbortController()

/** Flags that would let a CLI do more than read; no status command may carry one. */
const FORBIDDEN = ['--dangerously-skip-permissions', '--allow-all-tools', '--allow-all', '--yolo', 'logout']

/** A lookup that finds only the given files, by the bare name or absolute path it is asked for. */
function finding(files: Readonly<Record<string, string>>) {
  return vi.fn((command: string, _env?: Readonly<Record<string, string>>, _signal?: AbortSignal) => {
    const found = files[command]
    return found === undefined
      ? Promise.reject(new SubprocessExecutableNotFoundError(`${command} was not found`))
      : Promise.resolve(found)
  })
}

function options(overrides: Partial<CatalogOptions> = {}): CatalogOptions {
  return {
    subprocess: { resolveExecutable: finding({}) },
    platform: 'linux',
    arch: 'x64',
    env: { PATH: '/usr/local/bin:relative/bin::/usr/bin' },
    graceMs: 250,
    locateClaudeCode: () => '/sdk/claude',
    ...overrides,
  }
}

function byId(candidates: readonly AgentCliCandidate[], id: string): AgentCliCandidate {
  const found = candidates.find(candidate => candidate.id === id)
  if (found === undefined) return expect.unreachable(`expected candidate ${id}`)
  return found
}

/** The rows that a bundle's `cordis.patch.yml` inserts. */
function insertedRows(path: string): readonly { readonly id: string; readonly disabled?: boolean }[] {
  return (load(readFileSync(path, 'utf8')) as [{ insert: { id: string; disabled?: boolean }[] }])[0].insert
}

async function command(candidate: AgentCliCandidate): Promise<AgentCliStatusCommand | undefined> {
  return candidate.statusCommand(signal)
}

/** The candidate's usage command; the test fails when it has none. */
function usageCommand(candidate: AgentCliCandidate): AgentCliQuotaCommand {
  const { quota } = candidate
  if (quota?.kind !== 'command') return expect.unreachable(`expected a usage command for ${candidate.id}`)
  return quota
}

/** Each status command is a fixed status form: no sign-in, sign-out, or permission flag. */
function expectReadOnly(status: AgentCliStatusCommand | undefined): void {
  const args = status?.argv.slice(1) ?? []
  for (const flag of FORBIDDEN) expect(args).not.toContain(flag)
  if (args.includes('login')) expect(args.some(arg => arg === 'status' || arg === '--status')).toBe(true)
  for (const name of Object.keys(status?.env ?? {})) {
    expect(Object.values(ACP_AGENTS).flatMap(agent => agent.unsafeVariables)).not.toContain(name.toUpperCase())
  }
}

describe('agentCliCandidates', () => {
  it('lists the seven CLIs in order with their products and sign-in guidance', () => {
    expect(agentCliCandidates(options()).map(({ id, product, loginCommand, configDirVariable }) => (
      [id, product, loginCommand, configDirVariable]
    ))).toEqual([
      ['catalog:claude-code', 'Claude Code', 'claude auth login', 'CLAUDE_CONFIG_DIR'],
      ['catalog:codex', 'Codex', 'codex login', 'CODEX_HOME'],
      ['catalog:antigravity', 'Antigravity', 'agy login', 'HOME'],
      ['catalog:copilot', 'GitHub Copilot', 'copilot login', 'COPILOT_HOME'],
      ['catalog:grok', 'Grok Build', 'grok login', 'GROK_HOME'],
      ['catalog:droid', 'Factory Droid', 'droid', 'HOME'],
      ['catalog:opencode', 'OpenCode', 'opencode auth login', 'XDG_DATA_HOME'],
    ])
  })

  it('names the bundles and rows that turn each CLI on, and which of them the installation does not ship', () => {
    const activations = Object.fromEntries(agentCliCandidates(options()).map(candidate => [candidate.id, candidate.activations]))
    expect(activations).toEqual({
      'catalog:claude-code': [
        { bundle: '@deepseek-ai/dsh-llm-claude-code', role: 'route', onDemand: false },
        { bundle: '@deepseek-ai/dsh-subagent-claude-code', role: 'subagent', onDemand: true },
      ],
      'catalog:codex': [
        { bundle: '@deepseek-ai/dsh-llm-codex', row: 'llm-codex', role: 'route', onDemand: true },
        { bundle: '@deepseek-ai/dsh-subagent-codex', role: 'subagent', onDemand: true },
      ],
      // Antigravity's terms forbid a model route.
      'catalog:antigravity': [{ bundle: '@deepseek-ai/dsh-subagent-antigravity', role: 'subagent', onDemand: false }],
      ...Object.fromEntries(['copilot', 'grok', 'droid', 'opencode'].map(cli => [`catalog:${cli}`, [
        { bundle: '@deepseek-ai/dsh-llm-agent-cli', row: `llm-agent-cli-${cli}`, role: 'route', onDemand: false },
        { bundle: '@deepseek-ai/dsh-subagent-acp-agents', row: `subagent-${cli}`, role: 'subagent', onDemand: false },
      ]])),
    })
    // Every bundle is one the installation ships or installs on demand.
    const official: readonly string[] = [...OPTIONAL_BUNDLES, ...ON_DEMAND_BUNDLES]
    for (const bundle of Object.values(CATALOG_BUNDLES)) expect(official).toContain(bundle)
  })

  it('names rows that the ACP subagent, ACP model route, and Codex model route bundles ship switched off', () => {
    const subagents = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-subagent-acp-agents/cordis.patch.yml')
    // The catalog names the routes' bundle without depending on it, so its patch is read from the repository.
    const routes = fileURLToPath(new URL('../../../llm/llm-agent-cli/cordis.patch.yml', import.meta.url))
    const patches = new Map<string, ReturnType<typeof insertedRows>>([
      [CATALOG_BUNDLES.acpAgents, insertedRows(subagents)],
      [CATALOG_BUNDLES.acpAgentRoutes, insertedRows(routes)],
      [CATALOG_BUNDLES.codexRoute, insertedRows(fileURLToPath(new URL('../../../llm/llm-codex/cordis.patch.yml', import.meta.url)))],
    ])
    const uses = agentCliCandidates(options()).flatMap(candidate => candidate.activations.filter(use => use.row !== undefined))
    expect(uses).toHaveLength(9)
    for (const { bundle, row } of uses) {
      expect(patches.get(bundle)?.find(entry => entry.id === row)).toMatchObject({ disabled: true })
    }
  })

  it('checks Claude Code with the model route\'s CLI, option, and classification, in dsh\'s environment', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
    const claude = byId(agentCliCandidates(options()), 'catalog:claude-code')
    const status = await command(claude)
    expect(status).toEqual({ argv: ['/sdk/claude', '--setting-sources=', 'auth', 'status', '--json'], env: {}, graceMs: 250 })
    expectReadOnly(status)
    expect(claude.readStatus({
      stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }), stderr: '', exitCode: 0,
    })).toEqual({ state: 'signed-in', method: 'subscription', plan: 'max' })
    expect(claude.customConfigDir).toBe(false)
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/work')
    expect(claude.customConfigDir).toBe(true)
    expect(await command(byId(agentCliCandidates(options({ locateClaudeCode: () => undefined })), 'catalog:claude-code')))
      .toBeUndefined()
  })

  it('checks Codex and Antigravity on the absolute folders of PATH with their status forms', async () => {
    vi.stubEnv('CODEX_HOME', undefined)
    const resolveExecutable = finding({ codex: '/usr/bin/codex', agy: '/usr/local/bin/agy' })
    const candidates = agentCliCandidates(options({ subprocess: { resolveExecutable } }))
    const codex = await command(byId(candidates, 'catalog:codex'))
    expect(codex).toEqual({ argv: ['/usr/bin/codex', 'login', 'status'], env: {}, graceMs: 250 })
    expectReadOnly(codex)
    const agy = await command(byId(candidates, 'catalog:antigravity'))
    expect(agy).toEqual({ argv: ['/usr/local/bin/agy', 'login', '--status'], env: {}, graceMs: 250 })
    expectReadOnly(agy)
    expect(resolveExecutable).toHaveBeenCalledWith('codex', { PATH: '/usr/local/bin:/usr/bin' }, signal)
    expect(byId(candidates, 'catalog:codex').readStatus({ stdout: 'Logged in using ChatGPT\n', stderr: '', exitCode: 0 }))
      .toEqual({ state: 'signed-in', method: 'subscription' })
    expect(byId(candidates, 'catalog:antigravity').readStatus({ stdout: '', stderr: 'not signed in', exitCode: 1 }))
      .toEqual({ state: 'signed-out' })
    expect(byId(candidates, 'catalog:antigravity').customConfigDir).toBe(false)
    expect(byId(candidates, 'catalog:codex').customConfigDir).toBe(false)
    vi.stubEnv('CODEX_HOME', '/work')
    expect(byId(candidates, 'catalog:codex').customConfigDir).toBe(true)
  })

  it('has no command for a CLI that is not installed', async () => {
    const candidates = agentCliCandidates(options())
    expect(await command(byId(candidates, 'catalog:codex'))).toBeUndefined()
    expect(await command(byId(candidates, 'catalog:antigravity'))).toBeUndefined()
    expect(await usageCommand(byId(candidates, 'catalog:antigravity')).command(signal)).toBeUndefined()
  })

  it('takes Claude Code\'s usage limits from the route\'s requests, Antigravity\'s from `agy usage`, and none from the others', () => {
    const sources = Object.fromEntries(agentCliCandidates(options()).map(candidate => [candidate.id, candidate.quota?.kind]))
    expect(sources).toEqual({
      'catalog:claude-code': 'requests',
      'catalog:codex': undefined,
      'catalog:antigravity': 'command',
      'catalog:copilot': undefined,
      'catalog:grok': undefined,
      'catalog:droid': undefined,
      'catalog:opencode': undefined,
    })
    // A CLI without a source carries no `quota` field at all, so its entry in Settings has none either.
    expect(agentCliCandidates(options()).filter(candidate => 'quota' in candidate).map(candidate => candidate.id))
      .toEqual(['catalog:claude-code', 'catalog:antigravity'])
  })

  it('runs `agy usage` on an absolute folder of PATH, and on Windows only as a `.com` or `.exe` file', async () => {
    const resolveExecutable = finding({ agy: '/usr/local/bin/agy' })
    const usage = usageCommand(byId(agentCliCandidates(options({ subprocess: { resolveExecutable } })), 'catalog:antigravity'))
    const printed = await usage.command(signal)
    expect(printed).toEqual({ argv: ['/usr/local/bin/agy', 'usage'], env: {}, graceMs: 250 })
    expectReadOnly(printed)
    expect(resolveExecutable).toHaveBeenLastCalledWith('agy', { PATH: '/usr/local/bin:/usr/bin' }, signal)
    expect(usage.read({ stdout: 'Gemini Pro  daily  85%  in 3h', stderr: '', exitCode: 0 }, 1)).toEqual([
      { window: 'other', used: 0.15, state: 'ok', observedAt: 1 },
    ])

    const onWindows = finding({ agy: 'C:\\bin\\agy.exe' })
    const windowsUsage = usageCommand(byId(
      agentCliCandidates(options({ platform: 'win32', env: { Path: 'C:\\bin' }, subprocess: { resolveExecutable: onWindows } })),
      'catalog:antigravity',
    ))
    expect(await windowsUsage.command(signal)).toEqual({ argv: ['C:\\bin\\agy.exe', 'usage'], env: {}, graceMs: 250 })
    expect(onWindows).toHaveBeenLastCalledWith('agy', { PATH: 'C:\\bin', PATHEXT: '.COM;.EXE' }, signal)
  })

  it('fails with a code the registry logs when Antigravity is on Windows only as a script', async () => {
    const usageOnWindows = (scripts: Readonly<Record<string, string>>) => {
      const resolveExecutable = vi.fn((command: string, env?: Readonly<Record<string, string>>) => {
        const found = scripts[env?.['PATHEXT'] ?? '']
        return found === undefined ? Promise.reject(new SubprocessExecutableNotFoundError(command)) : Promise.resolve(found)
      })
      const candidates = agentCliCandidates(options({ platform: 'win32', env: { Path: 'C:\\npm' }, subprocess: { resolveExecutable } }))
      return usageCommand(byId(candidates, 'catalog:antigravity')).command(signal)
    }
    await expect(usageOnWindows({ '.CMD;.BAT': 'C:\\npm\\agy.cmd' })).rejects.toMatchObject({
      name: 'AgentAccountError', code: 'AGENT_ACCOUNT_SCRIPT_ONLY',
    })
    expect(await usageOnWindows({})).toBeUndefined()
  })

  it('checks each ACP CLI with its provider\'s Windows lookup, launch environment, and `--version`', async () => {
    vi.stubEnv('PATH', 'C:\\bin')
    const files = Object.fromEntries(Object.values(ACP_AGENTS).map(agent => [agent.executable, `C:\\bin\\${agent.executable}.exe`]))
    const candidates = agentCliCandidates(options({ platform: 'win32', subprocess: { resolveExecutable: finding(files) } }))
    for (const [name, agent] of Object.entries(ACP_AGENTS)) {
      const acp = byId(candidates, `catalog:${name}`)
      const status = await command(acp)
      expect(status).toEqual({ argv: [`C:\\bin\\${agent.executable}.exe`, '--version'], env: agent.launch(undefined).env, graceMs: 250 })
      expectReadOnly(status)
      expect(acp.customConfigDir).toBe(false)
      expect(acp.readStatus({ stdout: '1.0.0', stderr: '', exitCode: 0 })).toEqual({ state: 'unverifiable' })
    }
    const missing = agentCliCandidates(options({ platform: 'win32' }))
    expect(await command(byId(missing, 'catalog:copilot'))).toBeUndefined()
  })
})

describe('findOnPath', () => {
  function lookup(
    resolveExecutable: PathLookup['subprocess']['resolveExecutable'], env: NodeJS.ProcessEnv, platform: NodeJS.Platform = 'linux',
  ): PathLookup {
    return { subprocess: { resolveExecutable }, platform, env }
  }

  it('searches only the absolute folders of PATH, by the platform\'s name rules', async () => {
    const resolveExecutable = finding({ 'C:\\x\\codex.exe': 'C:\\x\\codex.exe' })
    expect(await findOnPath(lookup(resolveExecutable, { PATH: 'bin:.:' }), 'codex', signal)).toBeUndefined()
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(await findOnPath(lookup(resolveExecutable, { Path: '/usr/bin' }), 'codex', signal)).toBeUndefined()
    expect(await findOnPath(lookup(resolveExecutable, { Path: 'C:\\Windows;bin' }, 'win32'), 'codex', signal, '.EXE')).toBeUndefined()
    expect(resolveExecutable).toHaveBeenLastCalledWith('codex', { PATH: 'C:\\Windows', PATHEXT: '.EXE' }, signal)
    // An absolute command is checked even without a usable PATH.
    expect(await findOnPath(lookup(resolveExecutable, {}, 'win32'), 'C:\\x\\codex.exe', signal)).toBe('C:\\x\\codex.exe')
  })

  it('reports a failed lookup, and the signal\'s reason once it aborts', async () => {
    const failure = new Error('lookup failed')
    await expect(findOnPath(lookup(() => Promise.reject(failure), { PATH: '/usr/bin' }), 'codex', signal)).rejects.toBe(failure)
    const aborted = new AbortController()
    const reason = new Error('left')
    aborted.abort(reason)
    await expect(findOnPath(lookup(() => Promise.reject(failure), { PATH: '/usr/bin' }), 'codex', aborted.signal)).rejects.toBe(reason)
  })
})

describe('locateCodex', () => {
  const NATIVE = ['C:', 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor',
    'x86_64-pc-windows-msvc', 'bin', 'codex.exe'].join('\\')

  function windows(files: Readonly<Record<string, string>>, byExtension: Readonly<Record<string, string>> = {}): PathLookup {
    const resolveExecutable = vi.fn((command: string, env?: Readonly<Record<string, string>>) => {
      const found = byExtension[env?.['PATHEXT'] ?? ''] ?? files[command]
      return found === undefined ? Promise.reject(new SubprocessExecutableNotFoundError(command)) : Promise.resolve(found)
    })
    return { subprocess: { resolveExecutable }, platform: 'win32', env: { Path: 'C:\\npm' } }
  }

  it('starts an executable on PATH, or the native CLI beside the npm script on Windows', async () => {
    expect(await locateCodex(windows({}, { '.COM;.EXE': 'C:\\bin\\codex.exe' }), 'x64', signal)).toBe('C:\\bin\\codex.exe')
    expect(await locateCodex(windows({ [NATIVE]: NATIVE }, { '.CMD': 'C:\\npm\\codex.cmd' }), 'x64', signal)).toBe(NATIVE)
    expect(await locateCodex(windows({}, { '.CMD': 'C:\\npm\\codex.cmd' }), 'x64', signal)).toBeUndefined()
    expect(await locateCodex(windows({}), 'x64', signal)).toBeUndefined()
    // No native package exists for another architecture, so the script is not followed.
    expect(await locateCodex(windows({}, { '.CMD': 'C:\\npm\\codex.cmd' }), 'ia32', signal)).toBeUndefined()
  })

  it('uses the arm64 native package on Windows on Arm', async () => {
    const native = NATIVE.replace('codex-win32-x64', 'codex-win32-arm64').replace('x86_64', 'aarch64')
    expect(await locateCodex(windows({ [native]: native }, { '.CMD': 'C:\\npm\\codex.cmd' }), 'arm64', signal)).toBe(native)
  })
})
