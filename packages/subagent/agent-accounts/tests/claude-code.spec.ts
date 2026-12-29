/**
 * The Claude Code CLI's sign-in status: `auth status --json` reduced to non-identifying fields, and the platform
 * package the SDK would start. The packages that depend on the SDK test `claudeCodeExecutable` against its real install.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_CODE_CONFIG_DIR_VARIABLE,
  CLAUDE_CODE_LOGIN_COMMAND,
  CLAUDE_CODE_STATUS_ARGS,
  ClaudeCodeAccount,
  readClaudeCodeStatus,
  resolveClaudeCodeExecutable,
  runsOnMusl,
  setsClaudeConfigDir,
} from '../src/claude-code.ts'

beforeEach(() => { vi.stubEnv(CLAUDE_CODE_CONFIG_DIR_VARIABLE, undefined) })

afterEach(() => { vi.unstubAllEnvs() })

function stdout(value: unknown, exitCode = 0) {
  return { stdout: JSON.stringify(value), stderr: '', exitCode }
}

describe('readClaudeCodeStatus', () => {
  it('keeps the sign-in method and plan and drops every identifying field', () => {
    expect(readClaudeCodeStatus(stdout({
      loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max',
      email: 'person@example.com', orgId: 'org-1', orgName: 'Example',
    }))).toEqual({ state: 'signed-in', method: 'subscription', plan: 'max' })
    expect(readClaudeCodeStatus(stdout({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: null, apiKeySource: null })))
      .toEqual({ state: 'signed-in', method: 'subscription' })
    expect(readClaudeCodeStatus(stdout({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', apiKeySource: 'none' })))
      .toEqual({ state: 'signed-in', method: 'subscription', plan: 'pro' })
    expect(readClaudeCodeStatus(stdout({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max plan <b>' })))
      .toEqual({ state: 'signed-in', method: 'subscription' })
    expect(readClaudeCodeStatus(stdout({ loggedIn: true, authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' })))
      .toEqual({ state: 'signed-in', method: 'api-key' })
    expect(readClaudeCodeStatus(stdout({ loggedIn: true, authMethod: 'third_party' })))
      .toEqual({ state: 'signed-in' })
  })

  it('reads a Console sign-in, which reports claude.ai with a managed key, as an API key', () => {
    expect(readClaudeCodeStatus(stdout({
      loggedIn: true, authMethod: 'claude.ai', apiKeySource: '/login managed key', subscriptionType: null,
      email: 'person@example.com', orgName: 'Example',
    }))).toEqual({ state: 'signed-in', method: 'api-key' })
    // Any other key source beside a claude.ai sign-in is not a subscription this parser can name.
    expect(readClaudeCodeStatus(stdout({
      loggedIn: true, authMethod: 'claude.ai', apiKeySource: 'apiKeyHelper', subscriptionType: 'max',
    }))).toEqual({ state: 'signed-in' })
  })

  it('reads a signed-out answer whatever the exit code, and anything else as unknown', () => {
    expect(readClaudeCodeStatus(stdout({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }, 1)))
      .toEqual({ state: 'signed-out' })
    expect(readClaudeCodeStatus({ stdout: 'Not logged in', stderr: '', exitCode: 1 })).toEqual({ state: 'unknown' })
    expect(readClaudeCodeStatus(stdout({ authMethod: 'claude.ai' }))).toEqual({ state: 'unknown' })
    expect(readClaudeCodeStatus(stdout(['loggedIn']))).toEqual({ state: 'unknown' })
  })
})

describe('resolveClaudeCodeExecutable', () => {
  function resolver(installed: readonly string[]) {
    return vi.fn((specifier: string) => {
      if (installed.includes(specifier)) return `/store/${specifier}`
      throw Object.assign(new Error(`Cannot find module '${specifier}'`), { code: 'MODULE_NOT_FOUND' })
    })
  }

  it('tries the SDK platform packages in the SDK order', () => {
    const glibcMissing = resolver(['@anthropic-ai/claude-agent-sdk-linux-arm64-musl/claude'])
    expect(resolveClaudeCodeExecutable(glibcMissing, 'linux', 'arm64', false))
      .toBe('/store/@anthropic-ai/claude-agent-sdk-linux-arm64-musl/claude')
    expect(glibcMissing.mock.calls.map(([specifier]) => specifier)).toEqual([
      '@anthropic-ai/claude-agent-sdk-linux-arm64/claude',
      '@anthropic-ai/claude-agent-sdk-linux-arm64-musl/claude',
    ])
    // A musl host tries the musl package first, so an install with both variants reports the one the SDK starts.
    const both = resolver(['@anthropic-ai/claude-agent-sdk-linux-x64/claude', '@anthropic-ai/claude-agent-sdk-linux-x64-musl/claude'])
    expect(resolveClaudeCodeExecutable(both, 'linux', 'x64', true))
      .toBe('/store/@anthropic-ai/claude-agent-sdk-linux-x64-musl/claude')
    expect(resolveClaudeCodeExecutable(both, 'linux', 'x64', false))
      .toBe('/store/@anthropic-ai/claude-agent-sdk-linux-x64/claude')
    expect(resolveClaudeCodeExecutable(resolver(['@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe']), 'win32', 'x64', false))
      .toBe('/store/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe')
    const android = resolver([])
    expect(resolveClaudeCodeExecutable(android, 'android', 'arm64', false)).toBeUndefined()
    expect(android).toHaveBeenCalledWith('@anthropic-ai/claude-agent-sdk-linux-arm64-android/claude')
  })

  it('detects a musl Linux host as the SDK does', () => {
    const report = (value: object) => ({ getReport: vi.fn(() => value) })
    expect(runsOnMusl('linux', report({ header: { glibcVersionRuntime: '2.39' } }))).toBe(false)
    expect(runsOnMusl('linux', report({ header: {} }))).toBe(true)
    expect(runsOnMusl('linux', report({}))).toBe(true)
    expect(runsOnMusl('linux', report({ header: 'unreadable' }))).toBe(true)
    expect(runsOnMusl('linux', undefined)).toBe(false)
    const notLinux = report({})
    expect(runsOnMusl('win32', notLinux)).toBe(false)
    expect(notLinux.getReport).not.toHaveBeenCalled()
  })

  it('tries the next package after any resolution failure', () => {
    const broken = (specifier: string) => {
      if (specifier.includes('-musl')) return '/store/musl/claude'
      throw Object.assign(new Error('invalid package config'), { code: 'ERR_INVALID_PACKAGE_CONFIG' })
    }
    expect(resolveClaudeCodeExecutable(broken, 'linux', 'x64', false)).toBe('/store/musl/claude')
    expect(resolveClaudeCodeExecutable(broken, 'darwin', 'arm64', false)).toBeUndefined()
  })
})

describe('ClaudeCodeAccount', () => {
  it('builds the fixed read-only status command with the provider environment', () => {
    const account = new ClaudeCodeAccount('claude-work', () => ({ CLAUDE_CONFIG_DIR: '/work' }), 250, () => '/bin/claude')
    expect(account).toMatchObject({
      id: 'claude-work', product: 'Claude Code', loginCommand: CLAUDE_CODE_LOGIN_COMMAND,
      configDirVariable: 'CLAUDE_CONFIG_DIR', customConfigDir: true,
    })
    expect(CLAUDE_CODE_STATUS_ARGS).toEqual(['auth', 'status', '--json'])
    expect(account.statusCommand()).toEqual({
      argv: ['/bin/claude', 'auth', 'status', '--json'], env: { CLAUDE_CONFIG_DIR: '/work' }, graceMs: 250,
    })
    expect(account.readStatus(stdout({ loggedIn: false }, 1))).toEqual({ state: 'signed-out' })
    expect(new ClaudeCodeAccount('claude-work', () => ({}), 250, () => undefined).statusCommand()).toBeUndefined()
    // A broken install fails the check, not the registration.
    const broken = new ClaudeCodeAccount('claude-work', () => ({}), 250, () => { throw new Error('SDK missing') })
    expect(() => broken.statusCommand()).toThrow('SDK missing')
  })

  it('reports a configuration folder set by the provider or the parent environment, in any letter case', () => {
    expect(setsClaudeConfigDir({})).toBe(false)
    expect(setsClaudeConfigDir({ CLAUDE_CONFIG_DIR: '' })).toBe(false)
    expect(setsClaudeConfigDir({ claude_config_dir: '/work' })).toBe(true)
    vi.stubEnv(CLAUDE_CODE_CONFIG_DIR_VARIABLE, '/inherited')
    expect(setsClaudeConfigDir({})).toBe(true)
    // The provider's runs do not inherit an entry they remove.
    expect(setsClaudeConfigDir({ CLAUDE_CONFIG_DIR: undefined })).toBe(false)
  })

  it('reads the environment again for each check and each read of the folder flag, as a run does', () => {
    let env: Record<string, string | undefined> = {}
    const account = new ClaudeCodeAccount('claude-code', () => env, 250, () => '/bin/claude')
    expect(account.customConfigDir).toBe(false)
    env = { CLAUDE_CONFIG_DIR: '/work', CLAUDE_CODE_USE_BEDROCK: undefined }
    expect(account.customConfigDir).toBe(true)
    expect(account.statusCommand()?.env).toBe(env)
  })
})
