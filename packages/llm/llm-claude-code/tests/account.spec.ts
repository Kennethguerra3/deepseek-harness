/** The route's sign-in check agrees with the rule its requests apply, and runs the binary the SDK installed. */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeCodeExecutable } from '@deepseek-ai/dsh-agent-accounts/claude-code'
import { RouteAccount } from '../src/account.ts'
import { ClaudeCodeAdapter, PROVIDER } from '../src/adapter.ts'
import { resolveConfig } from '../src/config.ts'
import { DISCOVERY, fakeRuntime } from './fakes.ts'

const SIGNED_IN = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' }

function status(report: unknown) {
  return new RouteAccount(resolveConfig({})).readStatus({ stdout: JSON.stringify(report), stderr: '', exitCode: 0 })
}

describe('RouteAccount', () => {
  it.each([
    ['a subscription', {}, { state: 'signed-in', method: 'subscription', plan: 'max' }],
    ['a subscription whose key source is none', { apiKeySource: 'none' }, { state: 'signed-in', method: 'subscription', plan: 'max' }],
    ['claude.ai without a plan', { subscriptionType: null }, { state: 'signed-in' }],
    ['claude.ai with an empty plan', { subscriptionType: '' }, { state: 'signed-in' }],
    ['another backend', { apiProvider: 'bedrock' }, { state: 'signed-in' }],
    ['an unnamed backend', { apiProvider: null }, { state: 'signed-in' }],
    ['an API key beside a plan', { apiKeySource: 'ANTHROPIC_API_KEY' }, { state: 'signed-in', method: 'api-key' }],
    ['a Console sign-in', { apiKeySource: '/login managed key', subscriptionType: null }, { state: 'signed-in', method: 'api-key' }],
  ])('calls %s a subscription only when a request would be accepted', async (_name, change, expected) => {
    const report = { ...SIGNED_IN, ...change }
    const shown = status(report)
    expect(shown).toEqual(expected)
    // The same account, as the CLI reports it to a request.
    const { subscriptionType, apiProvider, apiKeySource } = { apiKeySource: undefined, ...report }
    const { runtime } = fakeRuntime([{
      discovery: {
        models: DISCOVERY.models,
        account: {
          email: 'person@example.com',
          ...typeof subscriptionType === 'string' ? { subscriptionType } : {},
          ...apiProvider === 'firstParty' || apiProvider === 'bedrock' ? { apiProvider } : {},
          ...apiKeySource === undefined ? {} : { apiKeySource },
        },
      },
    }])
    const accepted = await new ClaudeCodeAdapter(runtime, () => 0).listModels(PROVIDER).then(() => true, () => false)
    expect(accepted).toBe(shown.state === 'signed-in' && shown.method === 'subscription')
  })

  it('reads a signed-out answer, and anything but the documented object as unknown', () => {
    expect(status({ loggedIn: false, authMethod: 'none' })).toEqual({ state: 'signed-out' })
    expect(status(['loggedIn'])).toEqual({ state: 'unknown' })
  })

  it('finds the binary the SDK installed beside the package that depends on it', () => {
    const executable = claudeCodeExecutable(import.meta.url)
    expect(executable).toBeDefined()
    expect(existsSync(executable!)).toBe(true)
    expect(basename(executable!)).toBe(process.platform === 'win32' ? 'claude.exe' : 'claude')
  })
})
