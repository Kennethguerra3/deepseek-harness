// @vitest-environment jsdom
/** The page's registration, its copy in every locale, what each status shows, and its re-check and retry actions. */
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSlotRenderer, RemoteError, StaticRemoteAccess, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel, type PropsRenderSlots, type StandardSourceBinding } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AgentAccountEntry, AgentAccountsView, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { apply as hostApply } from '../src/index.ts'
import { apply, inject } from '../src/client/index.ts'

afterEach(cleanup)

const CLAUDE = brandString<AgentCliId>('claude-code')
const CODEX = brandString<AgentCliId>('codex')

function claude(status: AgentAccountEntry['status'], overrides: Partial<AgentAccountEntry> = {}): AgentAccountEntry {
  return {
    id: CLAUDE, product: 'Claude Code', loginCommand: 'claude auth login', configDirVariable: 'CLAUDE_CONFIG_DIR',
    customConfigDir: false, status, ...overrides,
  }
}

function codex(status: AgentAccountEntry['status']): AgentAccountEntry {
  return {
    id: CODEX, product: 'Codex', loginCommand: 'codex login', configDirVariable: 'CODEX_HOME', customConfigDir: false, status,
  }
}

function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

function failed<T>(): RemoteResult<T> {
  return { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
}

function Root({ renderSlot, close }: PropsRenderSlots<'settings.section'> & { close: () => void }) {
  return <main>{renderSlot('settings.section', { close })}</main>
}

async function bench(allowed = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.install(createSlotRenderer())
  const absentSession = createSnapshotStore<StandardSourceBinding>({ key: undefined, hooks: {}, keyedHooks: {}, props: {} })
  slots.installScope('session', { current: absentSession, bindingSource: () => absentSession, renderArea: () => null })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  slots.installLocale(locale)
  new StaticRemoteAccess(ctx, action => allowed && action === 'agentAccounts/list')
  const list = vi.fn<() => Promise<RemoteResult<AgentAccountsView>>>()
  const refresh = vi.fn<(id: AgentCliId) => Promise<RemoteResult<AgentAccountEntry>>>()
  new TestRemote(ctx, { agentAccounts: { list, refresh } })
  onTestFinished(slots.register({
    name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' } }, inject: () => ({ close: vi.fn() }),
  }, Root))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, slots, locale, list, refresh, fiber }
}

describe('ui-settings-agent-accounts registration', () => {
  it('keeps the host Loader entry inert and declares the services it uses', () => {
    expect(hostApply).not.toThrow()
    expect(inject).toEqual(['slots', 'locale', 'remote', 'remoteAccess'])
  })

  it('registers one page titled in every locale, and removes it when the plugin unloads', async () => {
    const { slots, locale, fiber } = await bench()
    const entry = slots.entries('settings.section')[0]!
    expect(slots.entries('settings.section')).toHaveLength(1)
    expect(entry.options).toMatchObject({ id: 'agent-accounts', order: 30 })
    expect(entry.locale).toBe('settings.agentAccounts')
    for (const [language, title] of Object.entries({
      en: 'Agent accounts', zh: '智能体账号', ja: 'エージェントのアカウント', es: 'Cuentas de agentes',
      fr: 'Comptes des agents', de: 'Agentenkonten', ru: 'Учётные записи агентов', pt: 'Contas de agentes',
    })) {
      if (language !== 'zh' && language !== 'en') {
        onTestFinished(locale.addLanguage({ id: language, label: language, fallback: 'en' }))
      }
      locale.setLocale(language)
      expect(resolveSlotLabel(entry.options.label)).toBe(title)
    }
    await fiber.dispose()
    expect(slots.entries('settings.section')).toEqual([])
  })

  it('registers nothing for a Peer that may not list the CLIs', async () => {
    const { slots, list } = await bench(false)
    expect(slots.entries('settings.section')).toEqual([])
    expect(list).not.toHaveBeenCalled()
  })

  it('reads again after the connection resets, once the page has read', async () => {
    const { ctx, slots, list } = await bench()
    ctx.emit('connection/reset')
    expect(list).not.toHaveBeenCalled()
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    await screen.findByText(/No agent CLI is registered/u)
    act(() => { ctx.emit('connection/reset') })
    await vi.waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
  })
})

describe('the agent accounts page', () => {
  it('shows each CLI with its state, method, and guidance, and never anything else from the Host', async () => {
    const { slots, list } = await bench()
    list.mockResolvedValue(ok({
      accounts: [
        claude({ state: 'signed-in', method: 'subscription', plan: 'max' }),
        codex({ state: 'signed-out' }),
      ],
    }))
    render(slots.renderSlot('root', {}))
    const skeleton = screen.getByRole('status', { name: 'Checking sign-in status…' })
    expect(skeleton.getAttribute('aria-busy')).toBe('true')
    expect(skeleton.textContent).toBe('')
    const claudeCard = await screen.findByRole('listitem', { name: 'Claude Code' })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Agent accounts' })).toBeTruthy()
    expect(within(claudeCard).getByText('Signed in')).toBeTruthy()
    expect(within(claudeCard).getByText('Subscription (max)')).toBeTruthy()
    expect(within(claudeCard).queryByText('claude auth login')).toBeNull()

    const codexCard = screen.getByRole('listitem', { name: 'Codex' })
    expect(within(codexCard).getByText('Not signed in')).toBeTruthy()
    expect(within(codexCard).getByText('None')).toBeTruthy()
    expect(within(codexCard).getByText(
      'Subagent runs may fail until you sign in. Run this command in a terminal on the computer where dsh runs, then check again.',
    )).toBeTruthy()
    expect(within(codexCard).getByText('codex login')).toBeTruthy()
    expect(screen.queryByText(/configuration folder/u)).toBeNull()
  })

  it('says when dsh runs a CLI with its own configuration folder, naming only the variable', async () => {
    const { slots, list } = await bench()
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-out' }, { customConfigDir: true })] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: 'Claude Code' })
    expect(within(card).getByText(
      'dsh runs Claude Code with a configuration folder other than the default, set by CLAUDE_CONFIG_DIR. '
      + 'Sign in from a terminal where CLAUDE_CONFIG_DIR has the same value.',
    )).toBeTruthy()
  })

  it('tells instances of one CLI apart by their provider id', async () => {
    const { slots, list, refresh } = await bench()
    const work = brandString<AgentCliId>('claude-work')
    list.mockResolvedValue(ok({
      accounts: [claude({ state: 'signed-in' }), claude({ state: 'signed-out' }, { id: work }), codex({ state: 'unknown' })],
    }))
    render(slots.renderSlot('root', {}))
    expect(await screen.findByRole('listitem', { name: 'Claude Code (claude-code)' })).toBeTruthy()
    const workCard = screen.getByRole('listitem', { name: 'Claude Code (claude-work)' })
    expect(within(workCard).getByRole('heading', { level: 3 }).textContent).toBe('Claude Code (claude-work)')
    expect(screen.getByRole('listitem', { name: 'Codex' })).toBeTruthy()
    refresh.mockResolvedValueOnce(ok(claude({ state: 'signed-in' }, { id: work })))
    await act(async () => { fireEvent.click(within(workCard).getByRole('button', { name: 'Check again: Claude Code (claude-work)' })) })
    expect(refresh).toHaveBeenCalledWith(work)
  })

  it.each([
    [{ state: 'signed-in', method: 'subscription' }, 'Signed in', 'Subscription', undefined],
    [{ state: 'signed-in', method: 'api-key' }, 'Signed in', 'API key', /bill the vendor's API account/u],
    [{ state: 'signed-in' }, 'Signed in', 'Other', undefined],
    [{ state: 'unknown' }, 'Status unknown', undefined, /Subagent runs still start/u],
    [{ state: 'not-installed' }, 'Not installed', undefined, /isn't installed on the computer where dsh runs/u],
  ] as const)('describes %j', async (status, state, method, hint) => {
    const { slots, list } = await bench()
    list.mockResolvedValue(ok({ accounts: [claude(status)] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: 'Claude Code' })
    expect(within(card).getByText(state)).toBeTruthy()
    if (method === undefined) expect(within(card).queryByText('Sign-in method')).toBeNull()
    else expect(within(card).getByText(method)).toBeTruthy()
    if (hint !== undefined) expect(within(card).getByText(hint)).toBeTruthy()
    expect(within(card).queryByText('claude auth login')).toBeNull()
  })

  it('lists a catalog CLI that no plugin runs, with its sign-in apart from any use, and where to turn it on', async () => {
    const { slots, list } = await bench()
    const listed = { ...codex({ state: 'signed-out' }), id: brandString<AgentCliId>('catalog:codex'), candidate: true } as const
    list.mockResolvedValue(ok({ accounts: [listed] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: 'Codex' })
    expect(within(card).getByText('Not signed in')).toBeTruthy()
    expect(within(card).getByText('Run this command in a terminal on the computer where dsh runs, then check again.')).toBeTruthy()
    expect(within(card).getByText('codex login')).toBeTruthy()
    expect(within(card).queryByText(/Subagent runs/u)).toBeNull()
    expect(within(card).getByText('Off. Turn it on in Models, under Subscriptions.')).toBeTruthy()
  })

  it.each([
    ['llm-codex', 'Codex', 'codex login', '@deepseek-ai/dsh-llm-codex'],
    ['llm-agent-cli-copilot', 'GitHub Copilot', 'copilot login', '@deepseek-ai/dsh-llm-agent-cli'],
  ] as const)('lists the CLI that the model route %s registered as running, with guidance apart from subagent runs', async (
    id, product, loginCommand, bundle,
  ) => {
    const { slots, list } = await bench()
    const listed: AgentAccountEntry = {
      id: brandString<AgentCliId>(id), product, loginCommand, configDirVariable: 'HOME', customConfigDir: false,
      status: { state: 'signed-out' }, activations: [{ bundle, row: id, role: 'route', onDemand: false }],
    }
    list.mockResolvedValue(ok({ accounts: [listed] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: product })
    expect(within(card).getByText('Not signed in')).toBeTruthy()
    expect(within(card).getByText('Run this command in a terminal on the computer where dsh runs, then check again.')).toBeTruthy()
    expect(within(card).getByText(loginCommand)).toBeTruthy()
    expect(within(card).queryByText(/Subagent runs/u)).toBeNull()
    expect(within(card).queryByText('Off. Turn it on in Models, under Subscriptions.')).toBeNull()
  })

  it.each([
    ['an API key', { state: 'signed-in', method: 'api-key' }, 'API key', 'warning'],
    ['another method', { state: 'signed-in' }, 'Other', 'warning'],
    ['the subscription', { state: 'signed-in', method: 'subscription' }, 'Subscription', 'done'],
  ] as const)('reads the Codex route\'s sign-in with %s in terms of the route', async (_name, status, method, dot) => {
    const { slots, list } = await bench()
    const listed: AgentAccountEntry = {
      id: brandString<AgentCliId>('llm-codex'), product: 'Codex', loginCommand: 'codex login', configDirVariable: 'CODEX_HOME',
      customConfigDir: false, status,
      activations: [{ bundle: '@deepseek-ai/dsh-llm-codex', row: 'llm-codex', role: 'route', onDemand: true }],
    }
    list.mockResolvedValue(ok({ accounts: [listed] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: 'Codex' })
    expect(within(card).getByText('Signed in').previousElementSibling?.getAttribute('data-state')).toBe(dot)
    expect(within(card).getByText(method)).toBeTruthy()
    expect(within(card).queryByText(/Runs bill/u)).toBeNull()
    const warned = dot === 'warning'
    expect(within(card).queryByText("Codex isn't signed in with your subscription, so its model route won't run. Run this command in a terminal on the computer where dsh runs, sign in with your subscription, then check again.") !== null).toBe(warned)
    expect(within(card).queryByText('codex login') !== null).toBe(warned)
  })

  it('keeps the subagent guidance for a subagent provider whose product also has a model route', async () => {
    const { slots, list } = await bench()
    const listed: AgentAccountEntry = {
      ...codex({ state: 'signed-out' }),
      activations: [
        { bundle: '@deepseek-ai/dsh-llm-codex', row: 'llm-codex', role: 'route', onDemand: true },
        { bundle: '@deepseek-ai/dsh-subagent-codex', role: 'subagent', onDemand: true },
      ],
    }
    list.mockResolvedValue(ok({ accounts: [listed] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: 'Codex' })
    expect(within(card).getByText(/^Subagent runs may fail until you sign in./u)).toBeTruthy()
  })

  it('shows the sign-in command of a CLI that cannot report its sign-in', async () => {
    const { slots, list } = await bench()
    list.mockResolvedValue(ok({ accounts: [codex({ state: 'unverifiable' })] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: 'Codex' })
    expect(within(card).getByText('Installed, sign-in can\'t be checked')).toBeTruthy()
    expect(within(card).getByText(/has no command that reports its sign-in/u)).toBeTruthy()
    expect(within(card).getByText('codex login')).toBeTruthy()
    expect(within(card).queryByText('Sign-in method')).toBeNull()
  })

  it('checks one CLI again and says so when the check does not reach the Host', async () => {
    const { slots, list, refresh } = await bench()
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-out' })] }))
    render(slots.renderSlot('root', {}))
    const card = await screen.findByRole('listitem', { name: 'Claude Code' })
    const answer = Promise.withResolvers<RemoteResult<AgentAccountEntry>>()
    refresh.mockReturnValueOnce(answer.promise)
    const button = within(card).getByRole('button', { name: 'Check again: Claude Code' })
    fireEvent.click(button)
    expect(refresh).toHaveBeenCalledWith(CLAUDE)
    expect(within(card).getByText('Checking…')).toBeTruthy()
    expect(button.hasAttribute('disabled')).toBe(true)
    await act(async () => { answer.resolve(ok(claude({ state: 'signed-in', method: 'api-key' }))) })
    expect(within(card).getByText('Signed in')).toBeTruthy()

    refresh.mockResolvedValueOnce(failed())
    await act(async () => { fireEvent.click(button) })
    expect(within(card).getByRole('alert').textContent).toBe('Couldn\'t check again. The status shown is from the last check.')
    expect(within(card).getByText('API key')).toBeTruthy()
  })

  it('writes its Chinese failure notices without a closing full stop', async () => {
    const { slots, list, locale } = await bench()
    locale.setLocale('zh')
    list.mockResolvedValueOnce(failed())
    render(slots.renderSlot('root', {}))
    expect((await screen.findByRole('alert')).querySelector('p')?.textContent).toBe('无法读取登录状态')
  })

  it('reports a failed read with a retry, and an empty roster once a read succeeds', async () => {
    const { slots, list } = await bench()
    list.mockResolvedValueOnce(failed())
    render(slots.renderSlot('root', {}))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Couldn\'t read the sign-in status.')).toBeTruthy()
    list.mockResolvedValueOnce(ok({ accounts: [] }))
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Retry' })) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(/No agent CLI is registered/u)).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })
})
