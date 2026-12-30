// @vitest-environment jsdom
/**
 * The Subscriptions section on the Models page and the agent accounts page's empty state: who gets them, a card per
 * agent CLI with its sign-in, its usage limit, and the switches of its uses, the command and its copy button, the way to
 * an on-demand bundle, and the Host changes they follow.
 */
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSlotRenderer, RemoteError, StaticRemoteAccess, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots, StandardSourceBinding } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AgentAccountEntry, AgentAccountStatus, AgentAccountsView, AgentCliActivation, AgentCliId, AgentCliRole, AgentQuotaView,
  AgentQuotaWindow,
} from '@deepseek-ai/dsh-agent-accounts/types'
import type { BundleInfo, PluginEntryId, PluginInfo, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { apply, inject } from '../src/client/index.ts'
import { CLAUDE_CODE_ROUTE_BUNDLE, CODEX_ROUTE_BUNDLE, type ActivationPluginManager } from '../src/client/activation-controller.ts'

afterEach(cleanup)

const ROUTE_BUNDLE = CLAUDE_CODE_ROUTE_BUNDLE
const CLAUDE_SUBAGENT = '@deepseek-ai/dsh-subagent-claude-code'
const CODEX = '@deepseek-ai/dsh-subagent-codex'
const ANTIGRAVITY = '@deepseek-ai/dsh-subagent-antigravity'
const ACP = '@deepseek-ai/dsh-subagent-acp-agents'
const ACP_CLIS = ['copilot', 'grok', 'droid', 'opencode'] as const

const ROUTE_ID = brandString<AgentCliId>('llm-claude-code')
const SUBAGENT_ID = brandString<AgentCliId>('claude-code')
const MANAGER_ACTIONS = new Set(['agentAccounts/list', 'pluginManager/setBundleEnabled'])

type ChangeAnswer = Awaited<ReturnType<ActivationPluginManager['setBundleEnabled']>>
type Application = Extract<ChangeAnswer, { ok: true }>['value']['application']

function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

function failed<T>(): RemoteResult<T> {
  return { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
}

function changed(application: Application, target: string = ROUTE_BUNDLE): ChangeAnswer {
  return ok({ changed: true, application, stage: 'enable', target })
}

function use(bundle: string, role: AgentCliRole, row?: string, onDemand = false): AgentCliActivation {
  return { bundle, ...row === undefined ? {} : { row }, role, onDemand }
}

/** The uses the catalog names, by CLI. */
const USES = {
  claude: [use(ROUTE_BUNDLE, 'route'), use(CLAUDE_SUBAGENT, 'subagent', undefined, true)],
  codex: [use(CODEX, 'subagent', undefined, true)],
  antigravity: [use(ANTIGRAVITY, 'subagent')],
  copilot: [use(ACP, 'subagent', 'subagent-copilot')],
  grok: [use(ACP, 'subagent', 'subagent-grok')],
  droid: [use(ACP, 'subagent', 'subagent-droid')],
  opencode: [use(ACP, 'subagent', 'subagent-opencode')],
} as const

const PRODUCTS = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', copilot: 'GitHub Copilot', grok: 'Grok Build',
  droid: 'Factory Droid', opencode: 'OpenCode',
} as const

type Cli = keyof typeof PRODUCTS

function candidate(cli: Cli, status: AgentAccountStatus = { state: 'not-installed' }): AgentAccountEntry {
  return {
    id: brandString<AgentCliId>(`catalog:${cli}`), product: PRODUCTS[cli], loginCommand: `${cli} login`,
    configDirVariable: `${cli.toUpperCase()}_HOME`, customConfigDir: false, status, candidate: true, activations: USES[cli],
  }
}

/** The seven catalog CLIs, with the statuses given and `not-installed` for the rest. */
function catalog(statuses: Partial<Record<Cli, AgentAccountStatus>> = {}): AgentAccountEntry[] {
  return (Object.keys(PRODUCTS) as Cli[]).map(cli => candidate(cli, statuses[cli]))
}

/** The Codex catalog entry with its on-demand model route listed before its subagent; the shared `USES` lists no route. */
function codexWithRoute(): AgentAccountEntry {
  return { ...candidate('codex'), activations: [use(CODEX_ROUTE_BUNDLE, 'route', 'llm-codex', true), ...USES.codex] }
}

/** The entry the Codex model route registers under its plugin name, which takes the catalog entry's place. */
function codexRoute(status: AgentAccountStatus): AgentAccountEntry {
  return {
    id: brandString<AgentCliId>('llm-codex'), product: 'Codex', loginCommand: 'codex login', configDirVariable: 'CODEX_HOME',
    customConfigDir: false, status, activations: [use(CODEX_ROUTE_BUNDLE, 'route', 'llm-codex', true), ...USES.codex],
  }
}

/** Turn the Codex model route on, as Plugins reports it once its bundle runs with its row on. */
function runCodexRoute(host: FakeManager): void {
  host.bundles.set(CODEX_ROUTE_BUNDLE, bundle(CODEX_ROUTE_BUNDLE, {
    enabled: true, rows: [{ rowId: 'llm-codex', moduleName: CODEX_ROUTE_BUNDLE }],
  }))
  host.rowsOn.add('llm-codex')
}

function claude(status: AgentAccountStatus, overrides: Partial<AgentAccountEntry> = {}): AgentAccountEntry {
  return {
    id: ROUTE_ID, product: 'Claude Code', loginCommand: 'claude auth login', configDirVariable: 'CLAUDE_CONFIG_DIR',
    customConfigDir: false, status, ...overrides,
  }
}

function bundle(name: string, overrides: Partial<BundleInfo> = {}): BundleInfo {
  return {
    name, official: true, availability: 'installation', enabled: false, installed: true, optional: true, removable: false,
    rows: [], overrides: [], ...overrides,
  }
}

/** An on-demand catalog entry the installation does not hold yet. */
function onDemand(name: string): BundleInfo {
  return bundle(name, { availability: 'missing', installed: false, installTarget: { spec: `${name}@0.4.0`, version: '0.4.0' } })
}

function entryOf(row: string): PluginEntryId {
  return brandString<PluginEntryId>(`entry:${row}`)
}

/**
 * The plugin manager as the Host answers it: every switch applies at once, and a bundle's rows, such as the ACP
 * bundle's, get their Loader entries while it runs.
 */
class FakeManager {
  readonly bundles = new Map<string, BundleInfo>([
    [ROUTE_BUNDLE, bundle(ROUTE_BUNDLE)],
    [CLAUDE_SUBAGENT, onDemand(CLAUDE_SUBAGENT)],
    [CODEX, onDemand(CODEX)],
    [ANTIGRAVITY, bundle(ANTIGRAVITY)],
    [ACP, bundle(ACP, { rows: ACP_CLIS.map(cli => ({ rowId: `subagent-${cli}`, moduleName: `${ACP}/${cli}` })) })],
  ])

  readonly rowsOn = new Set<string>()

  readonly listBundles = vi.fn<ActivationPluginManager['listBundles']>(async (options) => {
    const names = options?.names
    return ok([...this.bundles.values()].filter(info => names === undefined || names.includes(info.name)).map(info => this.shown(info)))
  })

  readonly listPlugins = vi.fn<ActivationPluginManager['listPlugins']>(async () => (
    ok([...this.bundles.values()].filter(info => info.enabled).flatMap(info => info.rows.map((row): PluginInfo => ({
      entryId: entryOf(row.rowId), moduleName: row.moduleName, enabled: this.rowsOn.has(row.rowId), fiberPhase: 'active',
      patchId: row.rowId,
    }))))
  ))

  readonly setBundleEnabled = vi.fn<ActivationPluginManager['setBundleEnabled']>(async (name, enabled) => {
    this.bundles.set(name, { ...this.bundles.get(name)!, enabled })
    return changed('applied', name)
  })

  readonly setPluginEnabled = vi.fn<ActivationPluginManager['setPluginEnabled']>(async (entryId, enabled) => {
    const row = String(entryId).slice('entry:'.length)
    if (enabled) this.rowsOn.add(row)
    else this.rowsOn.delete(row)
    return changed('applied', entryId)
  })

  private shown(info: BundleInfo): BundleInfo {
    if (!info.enabled) return info
    return { ...info, rows: info.rows.map(row => ({ ...row, entryId: entryOf(row.rowId) })) }
  }
}

type RootProps = PropsRenderSlots<'settings.section' | 'settings.models.account-routes'> & { close: () => void }

function Root({ renderSlot, close }: RootProps) {
  return (
    <>
      <ul aria-label="Providers">{renderSlot('settings.models.account-routes', {})}</ul>
      <main>{renderSlot('settings.section', { close })}</main>
    </>
  )
}

interface BenchOptions {
  /** Actions the Peer may call; the owner's by default. */
  readonly allowed?: ReadonlySet<string>
  /** Whether the Host serves the plugin manager. */
  readonly manager?: boolean
  /** Whether the Plugins page provides its navigation. */
  readonly navigation?: boolean
}

async function bench({ allowed = MANAGER_ACTIONS, manager = true, navigation = true }: BenchOptions = {}) {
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
  new StaticRemoteAccess(ctx, action => allowed.has(action))
  const list = vi.fn<() => Promise<RemoteResult<AgentAccountsView>>>()
  const refresh = vi.fn<(id: AgentCliId) => Promise<RemoteResult<AgentAccountEntry>>>()
  const refreshQuota = vi.fn<(id: AgentCliId) => Promise<RemoteResult<AgentAccountEntry>>>()
  const host = new FakeManager()
  const { listBundles, listPlugins, setBundleEnabled, setPluginEnabled } = host
  const remote = new TestRemote(ctx, {
    agentAccounts: { list, refresh, refreshQuota },
    ...manager ? { pluginManager: { listBundles, listPlugins, setBundleEnabled, setPluginEnabled } } : {},
  })
  const openList = vi.fn()
  const openBundle = vi.fn()
  if (navigation) {
    ctx.provide('pluginNavigation', { openBundle, openItem: vi.fn(), openList, openSection: vi.fn() })
  }
  const close = vi.fn()
  onTestFinished(slots.register({
    name: 'root',
    children: {
      'settings.section': { kind: 'list', scope: 'root' },
      'settings.models.account-routes': { kind: 'list', scope: 'root' },
    },
    inject: () => ({ close }),
  }, Root))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, slots, locale, remote, host, list, refresh, refreshQuota, openList, openBundle, close, fiber }
}

/** The Models page's providers list, which the section closes. */
function providers() {
  return within(screen.getByRole('list', { name: 'Providers' }))
}

async function card(name: string): Promise<HTMLElement> {
  return await providers().findByRole('listitem', { name })
}

describe('the Subscriptions section registration', () => {
  it('registers one section for a Peer that may switch bundles and list the CLIs, until the plugin unloads', async () => {
    const { slots, fiber } = await bench()
    const entries = slots.entries('settings.models.account-routes')
    expect(entries).toHaveLength(1)
    expect(entries[0]!.options).toMatchObject({ id: 'subscriptions', order: 0 })
    expect(entries[0]!.locale).toBe('settings.agentAccounts')
    await fiber.dispose()
    expect(slots.entries('settings.models.account-routes')).toEqual([])
  })

  it.each([
    ['no plugin manager', { manager: false }],
    ['a Peer that may not switch bundles', { allowed: new Set(['agentAccounts/list']) }],
    ['a Peer that may not list the CLIs', { allowed: new Set(['pluginManager/setBundleEnabled']) }],
  ] as const)('registers no section for %s', async (_name, options) => {
    const { slots, host } = await bench(options)
    expect(slots.entries('settings.models.account-routes')).toEqual([])
    expect(host.listBundles).not.toHaveBeenCalled()
  })
})

describe('the Subscriptions section', () => {
  it('shows a card per catalog CLI, in catalog order, under its own heading', async () => {
    const { slots, list } = await bench()
    const answer = Promise.withResolvers<RemoteResult<AgentAccountsView>>()
    list.mockReturnValueOnce(answer.promise)
    render(slots.renderSlot('root', {}))
    const section = await card('Subscriptions')
    const skeleton = within(section).getByRole('status', { name: 'Checking sign-in status…' })
    expect(skeleton.getAttribute('aria-busy')).toBe('true')
    await act(async () => { answer.resolve(ok({ accounts: catalog() })) })
    expect(within(section).getByRole('heading', { level: 3 }).textContent).toBe('Subscriptions')
    expect(within(section).getByText(/Agent CLIs that dsh can use with your subscriptions/u)).toBeTruthy()
    expect(within(section).getAllByRole('heading', { level: 4 }).map(heading => heading.textContent)).toEqual([
      'Claude Code', 'Codex', 'Antigravity', 'GitHub Copilot', 'Grok Build', 'Factory Droid', 'OpenCode',
    ])
    expect(within(section).queryByRole('status', { name: 'Checking sign-in status…' })).toBeNull()
  })

  it('states each CLI\'s install and sign-in in one line, with the command where a sign-in is needed', async () => {
    const { slots, list } = await bench()
    list.mockResolvedValue(ok({
      accounts: catalog({
        copilot: { state: 'signed-in', method: 'subscription', plan: 'pro' },
        grok: { state: 'signed-out' },
        droid: { state: 'unverifiable' },
        opencode: { state: 'unknown' },
        antigravity: { state: 'signed-in', method: 'api-key' },
      }),
    }))
    render(slots.renderSlot('root', {}))
    const copilot = await card('GitHub Copilot')
    expect(within(copilot).getByText('Installed · Signed in · Subscription (pro)').previousElementSibling?.getAttribute('data-state'))
      .toBe('done')
    expect(within(copilot).queryByText('copilot login')).toBeNull()

    const grok = await card('Grok Build')
    expect(within(grok).getByText('Installed · Not signed in').previousElementSibling?.getAttribute('data-state')).toBe('error')
    expect(within(grok).getByText('Run this command in a terminal on the computer where dsh runs, then check again.')).toBeTruthy()
    expect(within(grok).getByText('grok login')).toBeTruthy()
    expect(within(grok).getByRole('button', { name: 'Copy the sign-in command for Grok Build' })).toBeTruthy()

    const droid = await card('Factory Droid')
    expect(within(droid).getByText('Installed · Sign-in can\'t be checked')).toBeTruthy()
    expect(within(droid).getByText(/has no command that reports its sign-in/u)).toBeTruthy()
    expect(within(droid).getByText('droid login')).toBeTruthy()

    const opencode = await card('OpenCode')
    expect(within(opencode).getByText('Status unknown')).toBeTruthy()
    expect(within(opencode).getByText(/The sign-in check didn't finish/u)).toBeTruthy()

    const antigravity = await card('Antigravity')
    expect(within(antigravity).getByText('Installed · Signed in · API key')).toBeTruthy()
    expect(within(antigravity).getByText('Runs bill the vendor\'s API account, not a subscription.')).toBeTruthy()

    // Not installed: a CLI that only on-demand bundles run arrives with them; Claude Code's model route does not.
    expect(within(await card('Codex')).getByText(/Installing its model route or its subagent from Plugins also installs the copy/u))
      .toBeTruthy()
    const claudeCode = await card('Claude Code')
    expect(within(claudeCode).getByText('Not installed')).toBeTruthy()
    expect(within(claudeCode).getByText(/isn't installed on the computer where dsh runs, or dsh can't find it/u)).toBeTruthy()
  })

  it('turns on a CLI that a shared bundle runs: the bundle first, then only that CLI\'s row', async () => {
    const { slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: catalog() }))
    render(slots.renderSlot('root', {}))
    const copilot = await card('GitHub Copilot')
    expect(within(copilot).getByText('Use as a subagent')).toBeTruthy()
    expect(within(copilot).getByText('Adds a tool that the model uses to hand tasks to GitHub Copilot.')).toBeTruthy()
    const toggle = await within(copilot).findByRole('switch', { name: 'Use as a subagent: GitHub Copilot' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-describedby')).toBe(within(copilot).getByText(/Adds a tool/u).id)
    await act(async () => { fireEvent.click(toggle) })
    expect(host.setBundleEnabled).toHaveBeenCalledExactlyOnceWith(ACP, true)
    expect(host.setPluginEnabled).toHaveBeenCalledExactlyOnceWith(entryOf('subagent-copilot'), true)
    await vi.waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
    const grok = within(await card('Grok Build')).getByRole('switch', { name: 'Use as a subagent: Grok Build' })
    expect(grok.getAttribute('aria-checked')).toBe('false')

    await act(async () => { fireEvent.click(toggle) })
    expect(host.setPluginEnabled).toHaveBeenLastCalledWith(entryOf('subagent-copilot'), false)
    expect(host.setBundleEnabled).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('false') })
  })

  it('asks for a restart and another switch when a shared bundle applies only at the next start', async () => {
    const { slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: catalog() }))
    host.setBundleEnabled.mockResolvedValueOnce(changed('restart-required', ACP))
    render(slots.renderSlot('root', {}))
    const droid = await card('Factory Droid')
    await act(async () => { fireEvent.click(await within(droid).findByRole('switch')) })
    const notice = within(droid).getByText('Restart dsh, then turn Factory Droid on here again to finish.')
    expect(notice.getAttribute('role')).toBe('status')
    expect(host.setPluginEnabled).not.toHaveBeenCalled()
    // The notice belongs to the switched CLI alone.
    expect(within(await card('OpenCode')).queryByText(/Restart dsh/u)).toBeNull()
  })

  it('sends an on-demand subagent to Plugins, where it is downloaded and installed', async () => {
    const { slots, list, openBundle } = await bench()
    list.mockResolvedValue(ok({ accounts: catalog() }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    const install = await within(codex).findByRole('button', { name: 'Install in Plugins' })
    expect(within(codex).queryByRole('switch')).toBeNull()
    expect(within(codex).getByText('dsh doesn\'t include this subagent yet. Plugins downloads and installs it.')).toBeTruthy()
    fireEvent.click(install)
    expect(openBundle).toHaveBeenCalledExactlyOnceWith(CODEX)
    const claudeCode = await card('Claude Code')
    fireEvent.click(within(claudeCode).getByRole('button', { name: 'Install in Plugins' }))
    expect(openBundle).toHaveBeenLastCalledWith(CLAUDE_SUBAGENT)
  })

  it('names an on-demand subagent without a way to install it while Plugins cannot be opened', async () => {
    const { slots, list } = await bench({ navigation: false })
    list.mockResolvedValue(ok({ accounts: catalog() }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    await within(codex).findByText('dsh doesn\'t include this subagent yet. Plugins downloads and installs it.')
    expect(within(codex).queryByRole('button', { name: 'Install in Plugins' })).toBeNull()
  })

  it('says Antigravity runs only as a subagent, with no model switch', async () => {
    const { slots, list } = await bench()
    list.mockResolvedValue(ok({ accounts: catalog() }))
    render(slots.renderSlot('root', {}))
    const antigravity = await card('Antigravity')
    expect(within(antigravity).getByText('Use as a model')).toBeTruthy()
    expect(within(antigravity).getByText(
      'Subagent only: the terms of Antigravity don\'t allow using it as a model for another app.',
    )).toBeTruthy()
    expect((await within(antigravity).findAllByRole('switch')).map(item => item.getAttribute('aria-label')))
      .toEqual(['Use as a subagent: Antigravity'])
    // Other CLIs without a model route show no model row at all.
    expect(within(await card('Codex')).queryByText('Use as a model')).toBeNull()
  })

  it('shows a model switch for any CLI the catalog gives a model route, and turns on its bundle then its row', async () => {
    const { slots, list, host } = await bench()
    const routes = '@deepseek-ai/dsh-llm-agent-cli'
    host.bundles.set(routes, bundle(routes, {
      rows: ACP_CLIS.map(cli => ({ rowId: `llm-agent-cli-${cli}`, moduleName: `${routes}/${cli}` })),
    }))
    list.mockResolvedValue(ok({
      accounts: [{ ...candidate('copilot'), activations: [use(routes, 'route', 'llm-agent-cli-copilot'), ...USES.copilot] }],
    }))
    render(slots.renderSlot('root', {}))
    const copilot = await card('GitHub Copilot')
    expect(within(copilot).getByText(
      'GitHub Copilot appears in the model picker. It can read and search the workspace but can\'t edit files or run commands.',
    )).toBeTruthy()
    const toggle = await within(copilot).findByRole('switch', { name: 'Use as a model: GitHub Copilot' })
    await act(async () => { fireEvent.click(toggle) })
    expect(host.setBundleEnabled).toHaveBeenCalledExactlyOnceWith(routes, true)
    expect(host.setPluginEnabled).toHaveBeenCalledExactlyOnceWith(entryOf('llm-agent-cli-copilot'), true)
    await vi.waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
    // The subagent's switch belongs to another bundle and stays off.
    expect(within(copilot).getByRole('switch', { name: 'Use as a subagent: GitHub Copilot' }).getAttribute('aria-checked'))
      .toBe('false')
    expect(within(copilot).queryByText(/Subagent only/u)).toBeNull()
    // Claude Code keeps its own card even while the catalog does not name it.
    expect(within(await card('Claude Code')).getByRole('switch', { name: 'Use as a model: Claude Code' })).toBeTruthy()
  })

  it('sends an on-demand model route to Plugins and says the installation lacks a model route, not a subagent', async () => {
    const { slots, list, host, openBundle } = await bench()
    host.bundles.set(CODEX_ROUTE_BUNDLE, onDemand(CODEX_ROUTE_BUNDLE))
    list.mockResolvedValue(ok({ accounts: [codexWithRoute()] }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    await within(codex).findByText('dsh doesn\'t include this model route yet. Plugins downloads and installs it.')
    expect(within(codex).getByText('dsh doesn\'t include this subagent yet. Plugins downloads and installs it.')).toBeTruthy()
    expect(within(codex).getByText(/^Codex appears in the model picker\. It answers inside Codex's read-only sandbox/u)).toBeTruthy()
    // Either on-demand bundle brings the copy of Codex that dsh uses.
    expect(within(codex).getByText(/Installing its model route or its subagent from Plugins also installs the copy that dsh uses/u))
      .toBeTruthy()
    expect(within(codex).queryByRole('switch')).toBeNull()
    // The model route's row comes first, before the subagent's.
    const installs = within(codex).getAllByRole('button', { name: 'Install in Plugins' })
    expect(installs).toHaveLength(2)
    fireEvent.click(installs[0]!)
    expect(openBundle).toHaveBeenCalledExactlyOnceWith(CODEX_ROUTE_BUNDLE)
  })

  it('switches an installed Codex model route, whose row says it answers inside Codex\'s read-only sandbox', async () => {
    const { slots, list, host } = await bench()
    host.bundles.set(CODEX_ROUTE_BUNDLE, bundle(CODEX_ROUTE_BUNDLE, { rows: [{ rowId: 'llm-codex', moduleName: CODEX_ROUTE_BUNDLE }] }))
    list.mockResolvedValue(ok({ accounts: [codexWithRoute()] }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    const toggle = await within(codex).findByRole('switch', { name: 'Use as a model: Codex' })
    const hint = within(codex).getByText(
      'Codex appears in the model picker. It answers inside Codex\'s read-only sandbox, which can read the workspace and run commands but is set to block file changes.',
    )
    expect(toggle.getAttribute('aria-describedby')).toBe(hint.id)
    expect(within(codex).queryByText(/can't edit files or run commands/u)).toBeNull()
    expect(within(codex).queryByText(/doesn't include this model route/u)).toBeNull()
    // Installed but off: the catalog still looks for Codex on PATH; the copy that Plugins installed is checked once a
    // use is on, so the card does not send the user to Plugins again.
    expect(within(codex).getByText('Not installed')).toBeTruthy()
    expect(within(codex).getByText(
      'dsh checks the copy that Plugins installed once you turn on one of its uses below. Until then, it looks for this CLI on the computer where dsh runs and doesn\'t find it.',
    )).toBeTruthy()
    expect(within(codex).queryByText(/Installing its model route or its subagent/u)).toBeNull()
    await act(async () => { fireEvent.click(toggle) })
    expect(host.setBundleEnabled).toHaveBeenCalledExactlyOnceWith(CODEX_ROUTE_BUNDLE, true)
    expect(host.setPluginEnabled).toHaveBeenCalledExactlyOnceWith(entryOf('llm-codex'), true)
    await vi.waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
  })

  it('shows the Codex that a running model route registered, in place of the catalog\'s lookup', async () => {
    const { slots, list, host } = await bench()
    runCodexRoute(host)
    list.mockResolvedValue(ok({ accounts: [codexRoute({ state: 'not-installed' })] }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    const toggle = await within(codex).findByRole('switch', { name: 'Use as a model: Codex' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    // The route checks the copy that it runs, so a missing copy gets the general guidance, not a way to install it.
    expect(within(codex).getByText('Not installed')).toBeTruthy()
    expect(within(codex).getByText(/isn't installed on the computer where dsh runs, or dsh can't find it/u)).toBeTruthy()
    expect(within(codex).queryByText(/Installing its model route or its subagent/u)).toBeNull()
    expect(within(codex).queryByText(/dsh checks the copy that Plugins installed/u)).toBeNull()
  })

  it.each([
    ['an API key', { state: 'signed-in', method: 'api-key' }, 'Installed · Signed in · API key'],
    ['another method', { state: 'signed-in' }, 'Installed · Signed in · Other'],
  ] as const)('warns that the Codex route refuses a sign-in with %s, and shows the command', async (_name, status, line) => {
    const { slots, list, host } = await bench()
    runCodexRoute(host)
    list.mockResolvedValue(ok({ accounts: [codexRoute(status)] }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    const shown = await within(codex).findByText(line)
    expect(shown.previousElementSibling?.getAttribute('data-state')).toBe('warning')
    expect(within(codex).getByText("Codex isn't signed in with your subscription, so its model route won't run. Run this command in a terminal on the computer where dsh runs, sign in with your subscription, then check again.")).toBeTruthy()
    expect(within(codex).getByText('codex login')).toBeTruthy()
    expect(within(codex).queryByText(/Runs bill/u)).toBeNull()
  })

  it('reads the Codex route\'s subscription sign-in as ready, with no command', async () => {
    const { slots, list, host } = await bench()
    runCodexRoute(host)
    list.mockResolvedValue(ok({ accounts: [codexRoute({ state: 'signed-in', method: 'subscription' })] }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    const shown = await within(codex).findByText('Installed · Signed in · Subscription')
    expect(shown.previousElementSibling?.getAttribute('data-state')).toBe('done')
    expect(within(codex).queryByText(/its model route won't run/u)).toBeNull()
    expect(within(codex).queryByText('codex login')).toBeNull()
  })

  it('shows the sign-in of the Codex route even when a subagent provider of Codex registered first', async () => {
    const { slots, list, host } = await bench()
    runCodexRoute(host)
    const subagent: AgentAccountEntry = {
      ...codexRoute({ state: 'signed-in', method: 'subscription' }), id: brandString<AgentCliId>('codex'),
    }
    list.mockResolvedValue(ok({ accounts: [subagent, codexRoute({ state: 'signed-in', method: 'api-key' })] }))
    render(slots.renderSlot('root', {}))
    const codex = await card('Codex')
    expect(await within(codex).findByText('Installed · Signed in · API key')).toBeTruthy()
    expect(within(codex).queryByText('Installed · Signed in · Subscription')).toBeNull()
    expect(within(codex).getByText("Codex isn't signed in with your subscription, so its model route won't run. Run this command in a terminal on the computer where dsh runs, sign in with your subscription, then check again.")).toBeTruthy()
  })

  it('shows the route off with the API-key alternative, then the sign-in once switched on', async () => {
    const { slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    const answer = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    host.listBundles.mockReturnValueOnce(answer.promise)
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    expect(within(item).queryByRole('switch')).toBeNull()
    await act(async () => { answer.resolve(ok([bundle(ROUTE_BUNDLE)])) })
    const toggle = within(item).getByRole('switch', { name: 'Use as a model: Claude Code' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(within(item).getByText(/Chat with Claude through the Claude Code CLI/u)).toBeTruthy()
    expect(within(item).getByText(/To use an Anthropic API key instead, add it with Add model provider/u)).toBeTruthy()
    expect(within(item).queryByRole('button', { name: /Check again/u })).toBeNull()
    // Without a registered CLI there is no status, but the user can already sign in.
    expect(within(item).getByText(/If Claude Code isn't signed in yet, run this command/u)).toBeTruthy()
    expect(within(item).getByText('claude auth login')).toBeTruthy()
    expect(within(item).getByRole('button', { name: 'Copy the sign-in command for Claude Code' })).toBeTruthy()

    const change = Promise.withResolvers<ChangeAnswer>()
    host.setBundleEnabled.mockReturnValueOnce(change.promise)
    fireEvent.click(toggle)
    expect(host.setBundleEnabled).toHaveBeenCalledExactlyOnceWith(ROUTE_BUNDLE, true)
    expect(toggle.hasAttribute('disabled')).toBe(true)
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-in', method: 'subscription', plan: 'max' })] }))
    await act(async () => { change.resolve(changed('applied')) })
    await within(item).findByText('Installed · Signed in · Subscription (max)')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(within(item).queryByText('claude auth login')).toBeNull()
    expect(within(item).queryByRole('alert')).toBeNull()
  })

  it('shows the route\'s command and copies it while Claude Code is not signed in', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    onTestFinished(() => {
      if (original === undefined) Reflect.deleteProperty(navigator, 'clipboard')
      else Object.defineProperty(navigator, 'clipboard', original)
    })
    const { slots, list, host } = await bench()
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-out' }, { customConfigDir: true, activations: USES.claude })] }))
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    await within(item).findByText('Installed · Not signed in')
    expect(within(item).getByText(
      'Run this command in a terminal on the computer where dsh runs, choose your Claude subscription, then check again.',
    )).toBeTruthy()
    expect(within(item).getByText(/configuration folder other than the default, set by CLAUDE_CONFIG_DIR/u)).toBeTruthy()
    const copy = within(item).getByRole('button', { name: 'Copy the sign-in command for Claude Code' })
    expect(copy.textContent).toBe('Copy')
    await act(async () => { fireEvent.click(copy) })
    expect(writeText).toHaveBeenCalledExactlyOnceWith('claude auth login')
    expect(copy.textContent).toBe('Copied')
  })

  it.each([
    ['after the route', true],
    ['before the route', false],
  ])('shows the route\'s sign-in on the Claude Code card, not a subagent\'s listed %s', async (_name, routeFirst) => {
    const { slots, list, host } = await bench()
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    const subagent = claude({ state: 'signed-in', method: 'subscription', plan: 'pro' }, {
      id: SUBAGENT_ID, customConfigDir: true, activations: USES.claude,
    })
    const route = claude({ state: 'signed-out' }, { activations: USES.claude })
    list.mockResolvedValue(ok({ accounts: routeFirst ? [route, subagent] : [subagent, route] }))
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    await within(item).findByText('Installed · Not signed in')
    expect(within(item).queryByText(/Subscription \(pro\)/u)).toBeNull()
    expect(within(item).queryByText(/CLAUDE_CONFIG_DIR/u)).toBeNull()
    expect(providers().getAllByRole('heading', { level: 4, name: 'Claude Code' })).toHaveLength(1)
  })

  it('never shows the sign-in of a Claude Code subagent the catalog gives no uses', async () => {
    const { slots, list, host } = await bench()
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-in', method: 'subscription', plan: 'pro' }, { id: SUBAGENT_ID })] }))
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    await within(item).findByText('Couldn\'t check the sign-in')
    expect(within(item).queryByText(/Subscription \(pro\)/u)).toBeNull()
    expect(within(screen.getByRole('main')).getByRole('listitem', { name: 'Claude Code' })).toBeTruthy()
  })

  it.each([
    ['another method', { state: 'signed-in' }, 'Installed · Signed in · Other', /signed in with something other than a Claude subscription/u],
    ['an API key', { state: 'signed-in', method: 'api-key' }, 'Installed · Signed in · API key', /signed in with an API key, which doesn't/u],
  ] as const)('warns that a route sign-in with %s is not a subscription, and shows the command', async (_name, status, line, hint) => {
    const { slots, list, host } = await bench()
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [claude(status)] }))
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    const shown = await within(item).findByText(line)
    expect(shown.previousElementSibling?.getAttribute('data-state')).toBe('warning')
    expect(within(item).getByText(hint)).toBeTruthy()
    expect(within(item).getByText('claude auth login')).toBeTruthy()
  })

  it('checks a sign-in again, or reads the list again while the route has not registered its CLI', async () => {
    const { slots, list, refresh, host } = await bench()
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    await within(item).findByText('Couldn\'t check the sign-in')
    expect(within(item).getByText(/The sign-in check didn't finish/u)).toBeTruthy()
    const callsBefore = list.mock.calls.length
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'unknown' })] }))
    const button = within(item).getByRole('button', { name: 'Check again: Claude Code' })
    await act(async () => { fireEvent.click(button) })
    expect(list.mock.calls.length).toBe(callsBefore + 1)
    expect(refresh).not.toHaveBeenCalled()
    expect(within(item).getByText('Couldn\'t check the sign-in')).toBeTruthy()

    const answer = Promise.withResolvers<RemoteResult<AgentAccountEntry>>()
    refresh.mockReturnValueOnce(answer.promise)
    fireEvent.click(button)
    expect(refresh).toHaveBeenCalledExactlyOnceWith(ROUTE_ID)
    expect(within(item).getByText('Checking…')).toBeTruthy()
    expect(button.hasAttribute('disabled')).toBe(true)
    await act(async () => { answer.resolve(failed()) })
    expect(within(item).getByRole('alert').textContent).toBe('Couldn\'t check again. The status shown is from the last check.')
  })

  it('reports each failed read with its own retry, and checks while the list reads again', async () => {
    const { remote, slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: [candidate('codex')] }))
    render(slots.renderSlot('root', {}))
    const section = await card('Subscriptions')
    await within(await card('Codex')).findByRole('button', { name: 'Install in Plugins' })

    list.mockResolvedValueOnce(failed())
    await act(async () => { remote.emit('llm/adapters-updated', []) })
    const listFailed = await within(section).findByText('Couldn\'t read the sign-in status.')
    const answer = Promise.withResolvers<RemoteResult<AgentAccountsView>>()
    list.mockReturnValueOnce(answer.promise)
    fireEvent.click(within(listFailed.parentElement!).getByRole('button', { name: 'Retry' }))
    // The kept cards stay while the list reads again; Claude Code, not listed, waits for it.
    const claudeCode = await card('Claude Code')
    expect(within(claudeCode).getByText('Checking…')).toBeTruthy()
    expect(within(claudeCode).getByRole('button', { name: 'Check again: Claude Code' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { answer.resolve(ok({ accounts: [candidate('codex')] })) })
    expect(within(section).queryByRole('alert')).toBeNull()

    // The same list names no new use, so only the switches' own read runs, and fails.
    host.listBundles.mockResolvedValueOnce(failed())
    await act(async () => { remote.emit('plugin-manager/changed', [{ reason: 'enable' }]) })
    const usesFailed = await within(section).findByText('Couldn\'t read which subscriptions are turned on.')
    expect(within(claudeCode).getByRole('switch', { name: 'Use as a model: Claude Code' })).toBeTruthy()
    await act(async () => { fireEvent.click(within(usesFailed.parentElement!).getByRole('button', { name: 'Retry' })) })
    expect(within(section).queryByRole('alert')).toBeNull()
  })

  it('says when the installation lacks a use, and locks a switch the installation manages', async () => {
    const { slots, list, host } = await bench()
    host.bundles.delete(ROUTE_BUNDLE)
    host.bundles.set(ANTIGRAVITY, bundle(ANTIGRAVITY, { readOnlyReason: 'management-required' }))
    list.mockResolvedValue(ok({ accounts: catalog() }))
    render(slots.renderSlot('root', {}))
    const claudeCode = await card('Claude Code')
    await within(claudeCode).findByText('Not included in this dsh installation.')
    expect(within(claudeCode).queryAllByRole('switch')).toHaveLength(0)
    const antigravity = await card('Antigravity')
    expect(within(antigravity).getByText('This dsh installation manages this switch, so it can\'t be changed here.')).toBeTruthy()
    expect(within(antigravity).getByRole('switch').hasAttribute('disabled')).toBe(true)
  })

  it.each([
    ['restart-required', 'Restart dsh to finish switching Claude Code.', false],
    ['overridden', /a higher-priority configuration overrides it/u, false],
    ['failed', 'Couldn\'t switch Claude Code. Try again, or switch it from Plugins.', true],
  ] as const)('says what a switch that was %s left to do', async (application, text, error) => {
    const { slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    host.setBundleEnabled.mockResolvedValueOnce(changed(application))
    await act(async () => { fireEvent.click(await within(item).findByRole('switch')) })
    const notice = within(item).getByText(text)
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.className.includes('error')).toBe(error)
  })

  it('reads the switches and the sign-ins again when the Host says plugins, adapters, or the connection changed', async () => {
    const { ctx, slots, remote, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const item = await card('Claude Code')
    await within(item).findByRole('switch')
    const lists = list.mock.calls.length
    const reads = host.listBundles.mock.calls.length
    await act(async () => { remote.emit('plugin-manager/changed', [{ reason: 'enable' }]) })
    expect(list.mock.calls.length).toBe(lists + 1)
    expect(host.listBundles.mock.calls.length).toBe(reads + 1)
    await act(async () => { remote.emit('llm/adapters-updated', []) })
    expect(list.mock.calls.length).toBe(lists + 2)
    expect(host.listBundles.mock.calls.length).toBe(reads + 1)
    await act(async () => { ctx.emit('connection/reset') })
    expect(list.mock.calls.length).toBe(lists + 3)
    expect(host.listBundles.mock.calls.length).toBe(reads + 2)
  })

  it('reads the uses a later list names, once each', async () => {
    const { remote, slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    await within(await card('Claude Code')).findByRole('switch')
    expect(host.listBundles).toHaveBeenLastCalledWith({ names: [ROUTE_BUNDLE] })
    host.listBundles.mockClear()
    list.mockResolvedValue(ok({ accounts: catalog() }))
    await act(async () => { remote.emit('llm/adapters-updated', []) })
    await vi.waitFor(() => { expect(host.listBundles).toHaveBeenCalledTimes(1) })
    expect(host.listBundles).toHaveBeenCalledWith({ names: [ROUTE_BUNDLE, CLAUDE_SUBAGENT, CODEX, ANTIGRAVITY, ACP] })
    await act(async () => { remote.emit('llm/adapters-updated', []) })
    expect(host.listBundles).toHaveBeenCalledTimes(1)
  })

  it('stops calling the Host when the plugin unloads while a switch is running', async () => {
    const { slots, list, host, fiber } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const change = Promise.withResolvers<ChangeAnswer>()
    host.setBundleEnabled.mockReturnValueOnce(change.promise)
    fireEvent.click(await within(await card('Claude Code')).findByRole('switch'))
    const lists = list.mock.calls.length
    const reads = host.listBundles.mock.calls.length
    await act(async () => { await fiber.dispose() })
    await act(async () => { change.resolve(changed('applied')) })
    expect(list.mock.calls.length).toBe(lists)
    expect(host.listBundles.mock.calls.length).toBe(reads)
  })
})

describe('the usage limit line', () => {
  const HOUR = 3_600_000
  const NOW = Date.now()
  const SIGNED_IN: AgentAccountStatus = { state: 'signed-in', method: 'subscription' }
  const ANTIGRAVITY_ID = brandString<AgentCliId>('catalog:antigravity')

  function withQuota(entry: AgentAccountEntry, quota: AgentQuotaView): AgentAccountEntry {
    return { ...entry, quota }
  }

  function reported(...windows: AgentQuotaWindow[]): AgentQuotaView {
    return { source: 'requests', report: { state: 'reported', windows } }
  }

  /** The formats the line uses in English. */
  const time = (at: number) => new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    .format(at)

  /** The text after the line's label. */
  function lineOf(card: HTMLElement): string | null | undefined {
    return within(card).getByText('Usage limit').nextElementSibling?.textContent
  }

  it('shows the window closest to the limit that the route\'s requests reported, and when', async () => {
    const { slots, list } = await bench()
    const fiveHour: AgentQuotaWindow = { window: 'five-hour', used: 1, resetsAt: NOW + HOUR, state: 'reached', observedAt: NOW - HOUR }
    const weekly: AgentQuotaWindow = { window: 'weekly', used: 0.4, state: 'ok', observedAt: NOW }
    const route = withQuota(claude(SIGNED_IN, { activations: USES.claude }), reported(weekly, fiveHour))
    list.mockResolvedValue(ok({ accounts: [...catalog(), route] }))
    render(slots.renderSlot('root', {}))
    const claudeCode = await card('Claude Code')
    await vi.waitFor(() => { expect(lineOf(claudeCode)).toBe(`5-hour window · 100% used · Limit reached · Renews ${time(NOW + HOUR)}`) })
    expect(within(claudeCode).getByText(`Reported ${time(NOW - HOUR)}.`)).toBeTruthy()
    expect(within(claudeCode).queryByRole('button', { name: /Update the usage limit/u })).toBeNull()
  })

  it.each([
    ['a warning without a share', { window: 'weekly', state: 'warning', observedAt: NOW }, 'Weekly · Close to the limit'],
    ['a model window that has room', { window: 'weekly-model', state: 'ok', observedAt: NOW }, 'Weekly, per model · Available'],
    ['an unnamed period with a share', { window: 'other', used: 0.85, state: 'ok', observedAt: NOW }, '85% used'],
  ] as const)('words %s', async (_name, window, text) => {
    const { slots, list } = await bench()
    list.mockResolvedValue(ok({ accounts: [...catalog(), withQuota(claude(SIGNED_IN, { activations: USES.claude }), reported(window))] }))
    render(slots.renderSlot('root', {}))
    const claudeCode = await card('Claude Code')
    await vi.waitFor(() => { expect(lineOf(claudeCode)).toBe(text) })
  })

  it('says what is known before any report, and that a CLI without a source reports none', async () => {
    const { slots, list } = await bench()
    const accounts = catalog({ copilot: { state: 'unverifiable' }, antigravity: SIGNED_IN })
    list.mockResolvedValue(ok({
      accounts: [
        ...accounts.map(entry => entry.id === ANTIGRAVITY_ID
          ? withQuota(entry, { source: 'command', report: { state: 'unreported' } })
          : entry),
        withQuota(claude(SIGNED_IN, { activations: USES.claude }), { source: 'requests', report: { state: 'pending' } }),
      ],
    }))
    render(slots.renderSlot('root', {}))
    await vi.waitFor(async () => { expect(lineOf(await card('Claude Code'))).toBe('Shown after the first message that uses this CLI as a model.') })
    expect(lineOf(await card('GitHub Copilot'))).toBe('This CLI doesn\'t report its usage limit.')
    expect(lineOf(await card('Antigravity'))).toBe('The CLI didn\'t report its usage limit.')
    // A CLI that is not installed has no line at all.
    expect(within(await card('Codex')).queryByText('Usage limit')).toBeNull()
  })

  it('runs a CLI\'s usage command only when asked, and keeps the last limit when the call fails', async () => {
    const { slots, list, refreshQuota } = await bench()
    const antigravity = catalog({ antigravity: SIGNED_IN }).find(entry => entry.id === ANTIGRAVITY_ID)!
    list.mockResolvedValue(ok({
      accounts: catalog({ antigravity: SIGNED_IN }).map(entry => entry.id === ANTIGRAVITY_ID
        ? withQuota(entry, { source: 'command', report: { state: 'pending' } })
        : entry),
    }))
    render(slots.renderSlot('root', {}))
    const card_ = await card('Antigravity')
    await vi.waitFor(() => { expect(lineOf(card_)).toBe('Not checked yet.') })
    expect(refreshQuota).not.toHaveBeenCalled()

    const answer = Promise.withResolvers<RemoteResult<AgentAccountEntry>>()
    refreshQuota.mockReturnValueOnce(answer.promise)
    const update = within(card_).getByRole('button', { name: 'Update the usage limit: Antigravity' })
    expect(update.textContent).toBe('Update')
    await act(async () => { fireEvent.click(update) })
    expect(refreshQuota).toHaveBeenCalledExactlyOnceWith(ANTIGRAVITY_ID)
    expect(lineOf(card_)).toBe('Checking…')
    expect(update.hasAttribute('disabled')).toBe(true)
    const window: AgentQuotaWindow = { window: 'other', used: 0.15, state: 'ok', observedAt: NOW }
    const checked = withQuota(antigravity, { source: 'command', report: { state: 'reported', windows: [window] } })
    await act(async () => { answer.resolve(ok(checked)) })
    expect(lineOf(card_)).toBe('15% used')
    expect(within(card_).getByText(`Reported ${time(NOW)}.`)).toBeTruthy()

    refreshQuota.mockResolvedValueOnce(failed())
    await act(async () => { fireEvent.click(update) })
    expect(within(card_).getByRole('alert').textContent).toBe('Couldn\'t check the usage limit. The limit shown is from the last check.')
    expect(lineOf(card_)).toBe('15% used')
  })

  it.each([
    ['signed out', { state: 'signed-out' }],
    ['of unknown status', { state: 'unknown' }],
  ] as const)('offers no usage command for a CLI that is %s, nor an earlier report', async (_name, status) => {
    const { slots, list, refreshQuota } = await bench()
    const window: AgentQuotaWindow = { window: 'other', used: 0.15, state: 'ok', observedAt: NOW }
    list.mockResolvedValue(ok({
      accounts: catalog({ antigravity: status }).map(entry => entry.id === ANTIGRAVITY_ID
        ? withQuota(entry, { source: 'command', report: { state: 'reported', windows: [window] } })
        : entry),
    }))
    render(slots.renderSlot('root', {}))
    const antigravity = await card('Antigravity')
    await vi.waitFor(() => { expect(lineOf(antigravity)).toBe('Can be checked once the CLI is signed in.') })
    expect(within(antigravity).queryByRole('button', { name: /Update the usage limit/u })).toBeNull()
    expect(within(antigravity).queryByText(/^Reported /u)).toBeNull()
    expect(refreshQuota).not.toHaveBeenCalled()
  })

  it('says a report with no window reported nothing, in the active language', async () => {
    const { slots, list, locale } = await bench()
    const empty: AgentQuotaView = { source: 'command', report: { state: 'reported', windows: [] } }
    list.mockResolvedValue(ok({
      accounts: catalog({ antigravity: SIGNED_IN, copilot: { state: 'unverifiable' } }).map(entry => entry.id === ANTIGRAVITY_ID
        ? withQuota(entry, empty)
        : entry),
    }))
    onTestFinished(locale.addLanguage({ id: 'es', label: 'Español', fallback: 'en' }))
    act(() => { locale.setLocale('es') })
    render(slots.renderSlot('root', {}))
    const antigravity = await card('Antigravity')
    await vi.waitFor(() => {
      expect(within(antigravity).getByText('Cupo de uso').nextElementSibling?.textContent).toBe('La CLI no informó de su cupo.')
    })
    expect(within(await card('GitHub Copilot')).getByText('Esta CLI no informa de su cupo.')).toBeTruthy()
  })
})

describe('the route on the agent accounts page', () => {
  it.each([
    ['an API key', { state: 'signed-in', method: 'api-key' }, 'Signed in', 'warning', /signed in with an API key, which doesn't/u, true],
    ['another method', { state: 'signed-in' }, 'Signed in', 'warning', /signed in with something other than a Claude subscription/u, true],
    ['no sign-in', { state: 'signed-out' }, 'Not signed in', 'error', /choose your Claude subscription, then check again/u, true],
    ['an unfinished check', { state: 'unknown' }, 'Couldn\'t check the sign-in', 'warning', /The sign-in check didn't finish/u, false],
    ['a missing CLI', { state: 'not-installed' }, 'Not installed', 'idle', /isn't installed on the computer/u, false],
    ['a CLI that cannot report', { state: 'unverifiable' }, 'Installed, sign-in can\'t be checked', 'idle', /has no command that reports/u, true],
    ['a subscription', { state: 'signed-in', method: 'subscription', plan: 'max' }, 'Signed in', 'done', undefined, false],
  ] as const)('describes %s as the route sees it, not as a subagent', async (_name, status, state, dot, hint, command) => {
    const { slots, list, host } = await bench()
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [claude(status)] }))
    render(slots.renderSlot('root', {}))
    const item = await within(screen.getByRole('main')).findByRole('listitem', { name: 'Claude Code (subscription)' })
    expect(within(item).getByText(state).previousElementSibling?.getAttribute('data-state')).toBe(dot)
    if (hint !== undefined) expect(within(item).getByText(hint)).toBeTruthy()
    expect(within(item).queryByText('claude auth login') !== null).toBe(command)
    expect(within(item).queryByText(/subagent|Runs bill/iu)).toBeNull()
  })
})

describe('the agent accounts page with no CLI registered', () => {
  it('turns the route on, after which its CLI is read again', async () => {
    const { slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const page = screen.getByRole('main')
    const enable = await within(page).findByRole('button', { name: 'Turn on Claude Code (subscription)' })
    expect(within(page).getByText(/Turn on Claude Code \(subscription\) to chat with your Claude subscription/u)).toBeTruthy()
    const change = Promise.withResolvers<ChangeAnswer>()
    host.setBundleEnabled.mockReturnValueOnce(change.promise)
    fireEvent.click(enable)
    expect(host.setBundleEnabled).toHaveBeenCalledExactlyOnceWith(ROUTE_BUNDLE, true)
    expect(enable.hasAttribute('disabled')).toBe(true)
    const lists = list.mock.calls.length
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [claude({ state: 'signed-in', method: 'subscription' })] }))
    await act(async () => { change.resolve(changed('restart-required')) })
    await vi.waitFor(() => { expect(list.mock.calls.length).toBeGreaterThan(lists) })
    expect(await within(page).findByRole('listitem', { name: 'Claude Code (subscription)' })).toBeTruthy()
  })

  it('says what a switch left to do while the page is still empty', async () => {
    const { slots, list, host } = await bench()
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    host.setBundleEnabled.mockResolvedValueOnce(changed('failed'))
    await act(async () => { fireEvent.click(await within(main).findByRole('button', { name: 'Turn on Claude Code (subscription)' })) })
    expect(within(main).getByRole('status').textContent).toBe('Couldn\'t switch Claude Code (subscription). Try again, or switch it from Plugins.')
  })

  it('opens the Plugins list after leaving the page', async () => {
    const { slots, list, host, openList, close } = await bench()
    host.bundles.set(ROUTE_BUNDLE, bundle(ROUTE_BUNDLE, { enabled: true }))
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    const open = await within(main).findByRole('button', { name: 'Open Plugins' })
    expect(within(main).queryByRole('button', { name: 'Turn on Claude Code (subscription)' })).toBeNull()
    fireEvent.click(open)
    expect(close).toHaveBeenCalledTimes(1)
    expect(openList).toHaveBeenCalledTimes(1)
  })

  it('offers only the route while the Plugins page cannot be opened', async () => {
    const { slots, list } = await bench({ navigation: false })
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    await within(main).findByRole('button', { name: 'Turn on Claude Code (subscription)' })
    expect(within(main).getAllByRole('button')).toHaveLength(1)
  })

  it('offers no action it cannot take', async () => {
    const { slots, list } = await bench({ manager: false, navigation: false })
    list.mockResolvedValue(ok({ accounts: [] }))
    render(slots.renderSlot('root', {}))
    const main = screen.getByRole('main')
    await within(main).findByText(/No agent CLI is registered yet/u)
    expect(within(main).queryByRole('button')).toBeNull()
  })
})
