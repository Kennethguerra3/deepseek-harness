/** The adapter serves the CLI's model catalog and refuses a CLI that would not bill a Claude subscription. */
import { describe, expect, it } from 'vitest'
import type { AccountInfo } from '@anthropic-ai/claude-agent-sdk'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { ClaudeCodeAdapter, PROVIDER } from '../src/adapter.ts'
import type { Config } from '../src/config.ts'
import { SIGN_IN_REQUIRED_MESSAGE, SUBSCRIPTION_REQUIRED_MESSAGE } from '../src/failure.ts'
import { collect, DISCOVERY, fakeRuntime, textReply } from './fakes.ts'
import type { Script } from './fakes.ts'

function adapterOf(scripts: Script[], config: Config = {}) {
  const clock = { now: 0 }
  const fake = fakeRuntime(scripts, config)
  const adapter = new ClaudeCodeAdapter(fake.runtime, () => clock.now)
  return { adapter, clock, lifetime: fake.lifetime, queries: fake.queries, children: fake.children }
}
const account = (value: AccountInfo): Script => ({ discovery: { models: DISCOVERY.models, account: value } })
const request = (model: string): GenerateOptions => ({
  provider: 'claude-code', model, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
})

describe('Claude Code adapter', () => {
  it('names the route with the configured display name', () => {
    const { adapter } = adapterOf([{}], { displayName: 'Claude (Max)' })
    expect(PROVIDER).toBe('claude-code')
    expect(adapter.providerInfo(PROVIDER)).toEqual({ id: 'claude-code', name: 'Claude (Max)' })
  })

  it('lists the CLI models as text-only entries and resolves context and efforts per model', async () => {
    const { adapter } = adapterOf([{}])
    expect(await adapter.listModels('claude-code')).toEqual([
      { provider: 'claude-code', id: 'default', name: 'Default (recommended)', description: 'Opus 5 with 1M context', inputModalities: ['text'] },
      { provider: 'claude-code', id: 'haiku', name: 'Haiku', inputModalities: ['text'] },
    ])
    expect(await adapter.resolveModel('claude-code', 'default')).toEqual({
      provider: 'claude-code', id: 'default', name: 'Default (recommended)', description: 'Opus 5 with 1M context',
      inputModalities: ['text'], context: { contextWindow: 1_000_000 },
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] },
    })
    expect(await adapter.resolveModel('claude-code', 'haiku')).toEqual({
      provider: 'claude-code', id: 'haiku', name: 'Haiku', inputModalities: ['text'], context: { contextWindow: 200_000 },
    })
    expect(await adapter.resolveModel('claude-code', 'claude-opus-5[1m]')).toEqual({
      provider: 'claude-code', id: 'claude-opus-5[1m]', name: 'claude-opus-5[1m]', inputModalities: ['text'], context: { contextWindow: 1_000_000 },
    })
  })

  it('reads the CLI once for concurrent callers and again for the picker or a request once the reading is older than modelsMaxAgeMs', async () => {
    const { adapter, clock, queries } = adapterOf([{}], { modelsMaxAgeMs: 1000 })
    await Promise.all([adapter.listModels('claude-code'), adapter.resolveModel('claude-code', 'haiku')])
    expect(queries).toHaveLength(1)
    clock.now = 1000
    await adapter.listModels('claude-code')
    expect(queries).toHaveLength(1)
    clock.now = 1001
    await adapter.resolveModel('claude-code', 'haiku')
    expect(queries).toHaveLength(2)
    clock.now = 2002
    await adapter.listModels('claude-code')
    expect(queries).toHaveLength(3)
  })

  it('refuses a request after the CLI changed from a subscription to an API key and the reading reached its age', async () => {
    const apiKey = account({ email: 'person@example.com', apiKeySource: '/login managed key', apiProvider: 'firstParty' })
    const { adapter, clock, queries } = adapterOf([{}, { messages: textReply('ok') }, apiKey], { modelsMaxAgeMs: 1000 })
    await collect(adapter.stream(request('haiku')))
    clock.now = 1001
    await expect(collect(adapter.stream(request('haiku')))).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL', message: SUBSCRIPTION_REQUIRED_MESSAGE })
    expect(queries).toHaveLength(3)
  })

  it('refuses a signed-out CLI with the sign-in command, without a process per catalog read, and asks again for a request', async () => {
    const { adapter, clock, queries } = adapterOf([account({}), account({ apiProvider: 'firstParty' }), {}], { modelsMaxAgeMs: 1000 })
    const signedOut = { code: 'MISSING_CREDENTIAL', message: SIGN_IN_REQUIRED_MESSAGE }
    await expect(adapter.listModels('claude-code')).rejects.toMatchObject(signedOut)
    clock.now = 1000
    await expect(adapter.listModels('claude-code')).rejects.toMatchObject(signedOut)
    expect(queries).toHaveLength(1)
    await expect(adapter.resolveModel('claude-code', 'haiku')).rejects.toMatchObject(signedOut)
    expect(queries).toHaveLength(2)
    clock.now = 2001
    expect(await adapter.listModels('claude-code')).toHaveLength(2)
    expect(queries).toHaveLength(3)
  })

  it.each<[string, AccountInfo]>([
    ['an API key', { email: 'person@example.com', apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' }],
    ['an API key beside a subscription', { subscriptionType: 'Claude Max', apiKeySource: 'apiKeyHelper', apiProvider: 'firstParty' }],
    ['a console token', { email: 'person@example.com', tokenSource: 'console', apiProvider: 'firstParty' }],
    ['an empty subscription', { subscriptionType: '', tokenSource: 'oauth', apiProvider: 'firstParty' }],
    ['another backend', { subscriptionType: 'Claude Max', apiProvider: 'bedrock' }],
    ['an unnamed backend', { subscriptionType: 'Claude Max' }],
  ])('refuses a CLI signed in with %s, because it would not bill the subscription', async (_label, value) => {
    const { adapter, queries, children } = adapterOf([account(value), { messages: textReply('ok') }])
    const refused = { code: 'MISSING_CREDENTIAL', message: SUBSCRIPTION_REQUIRED_MESSAGE }
    await expect(collect(adapter.stream(request('haiku')))).rejects.toMatchObject(refused)
    expect(queries).toHaveLength(1)
    expect(children).toHaveLength(1)
  })

  it('accepts a subscription account that reports no API key in use', async () => {
    const { adapter } = adapterOf([account({ subscriptionType: 'Claude Max', apiKeySource: 'none', tokenSource: 'claude.ai', apiProvider: 'firstParty' })])
    expect(await adapter.listModels('claude-code')).toHaveLength(2)
  })

  it('ends a cancelled caller\'s wait at once and lets the shared read finish for the others', async () => {
    const { adapter, queries } = adapterOf([{}, { messages: textReply('ok') }])
    const cancel = new AbortController()
    const listing = adapter.listModels('claude-code')
    const resolving = adapter.resolveModel('claude-code', 'haiku', cancel.signal)
    const streaming = collect(adapter.stream({ ...request('haiku'), signal: cancel.signal }))
    cancel.abort()
    await expect(resolving).rejects.toMatchObject({ code: 'ABORTED' })
    await expect(streaming).rejects.toMatchObject({ code: 'ABORTED' })
    expect(await listing).toHaveLength(2)
    expect(queries).toHaveLength(1)
  })

  it('does not keep a failed read', async () => {
    const { adapter, queries } = adapterOf([{ discovery: new Error('exit 1') }, {}])
    await expect(adapter.resolveModel('claude-code', 'haiku')).rejects.toMatchObject({ code: 'TRANSPORT' })
    expect((await adapter.resolveModel('claude-code', 'haiku')).name).toBe('Haiku')
    expect(queries).toHaveLength(2)
  })

  it('asks for adaptive thinking only on a model that lists it', async () => {
    const { adapter, queries } = adapterOf([{}, { messages: textReply('ok') }])
    await collect(adapter.stream(request('default')))
    await collect(adapter.stream(request('haiku')))
    await collect(adapter.stream(request('unlisted')))
    expect(queries.slice(1).map(query => query.options.thinking)).toEqual([{ type: 'adaptive', display: 'summarized' }, undefined, undefined])
    expect(queries.slice(1).every(query => query.closed)).toBe(true)
  })
})
