/**
 * The switches of agent CLI uses: one read for every tracked use, each switch outcome, a use with a row that a shared
 * bundle ships off, and answers dropped after a detach or unload.
 */
import { setImmediate } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { AgentCliActivation } from '@deepseek-ai/dsh-agent-accounts/types'
import type {
  BundleInfo, PluginEntryId, PluginInfo, ReadOnlyReason, RemoteResult,
} from '@deepseek-ai/dsh-api-remotes/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ActivationsController, CLAUDE_CODE_ROUTE, CLAUDE_CODE_ROUTE_BUNDLE, activationKey, type ActivationPluginManager,
  type ActivationTarget,
} from '../src/client/activation-controller.ts'

type ChangeAnswer = Awaited<ReturnType<ActivationPluginManager['setBundleEnabled']>>
type Application = Extract<ChangeAnswer, { ok: true }>['value']['application']

const ACP = '@deepseek-ai/dsh-subagent-acp-agents'
const COPILOT: ActivationTarget = { bundle: ACP, row: 'subagent-copilot' }
const COPILOT_KEY = `${ACP}#subagent-copilot`
const COPILOT_ENTRY = brandString<PluginEntryId>('entry-copilot')
const ROUTE = { bundle: CLAUDE_CODE_ROUTE_BUNDLE }
/** Copilot's use as the catalog names it: the controller keeps only its bundle and row. */
const COPILOT_USE: AgentCliActivation = { ...COPILOT, role: 'subagent', onDemand: false }

function bundle(overrides: Partial<BundleInfo> = {}): BundleInfo {
  return {
    name: CLAUDE_CODE_ROUTE_BUNDLE, official: true, availability: 'installation', enabled: false, installed: true,
    optional: true, removable: false, rows: [], overrides: [], ...overrides,
  }
}

/** The shared ACP bundle; its Copilot row has a Loader entry only while the bundle runs. */
function acp(enabled: boolean, overrides: Partial<BundleInfo> = {}): BundleInfo {
  const row = { rowId: 'subagent-copilot', moduleName: '@deepseek-ai/dsh-subagent-acp-agents/copilot' }
  return bundle({ name: ACP, enabled, rows: [enabled ? { ...row, entryId: COPILOT_ENTRY } : row], ...overrides })
}

/** The Loader entry of Copilot's row; a read-only one has no patch to switch. */
function plugin(enabled: boolean, readOnlyReason?: ReadOnlyReason): PluginInfo {
  const entry = {
    entryId: COPILOT_ENTRY, moduleName: '@deepseek-ai/dsh-subagent-acp-agents/copilot', enabled, fiberPhase: 'active',
  } as const
  return readOnlyReason === undefined ? { ...entry, patchId: 'patch-copilot' } : { ...entry, readOnlyReason }
}

function listed<T>(...values: T[]): RemoteResult<T[]> {
  return { ok: true, value: values }
}

function changed(application: Application, target = CLAUDE_CODE_ROUTE_BUNDLE): ChangeAnswer {
  return { ok: true, value: { changed: true, application, stage: 'enable', target } }
}

function failed<T>(): RemoteResult<T> {
  return { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
}

function scripted(targets: readonly ActivationTarget[] = [CLAUDE_CODE_ROUTE]) {
  const listBundles = vi.fn<ActivationPluginManager['listBundles']>()
  const listPlugins = vi.fn<ActivationPluginManager['listPlugins']>()
  const setBundleEnabled = vi.fn<ActivationPluginManager['setBundleEnabled']>()
  const setPluginEnabled = vi.fn<ActivationPluginManager['setPluginEnabled']>()
  const controller = new ActivationsController(targets)
  return {
    listBundles, listPlugins, setBundleEnabled, setPluginEnabled, controller,
    remote: { listBundles, listPlugins, setBundleEnabled, setPluginEnabled },
  }
}

describe('activationKey', () => {
  it('names a bundle alone, or a bundle and its row', () => {
    expect(activationKey(ROUTE)).toBe(CLAUDE_CODE_ROUTE_BUNDLE)
    expect(activationKey(COPILOT)).toBe(COPILOT_KEY)
  })
})

describe('ActivationsController', () => {
  it('reads nothing until a plugin manager attaches and something asks, then reads only the tracked bundles', async () => {
    const { listBundles, listPlugins, controller, remote } = scripted()
    controller.ensure()
    controller.changed()
    await controller.load()
    await controller.setEnabled(ROUTE, true)
    expect(controller.store.getSnapshot().phase).toBe('unavailable')
    expect(listBundles).not.toHaveBeenCalled()

    controller.attach(remote)
    expect(controller.store.getSnapshot().phase).toBe('idle')
    controller.changed()
    controller.track([CLAUDE_CODE_ROUTE])
    expect(listBundles).not.toHaveBeenCalled()
    listBundles.mockResolvedValueOnce(listed(bundle({ enabled: true })))
    controller.ensure()
    expect(controller.store.getSnapshot().phase).toBe('loading')
    controller.ensure()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().phase).toBe('ready') })
    expect(listBundles).toHaveBeenCalledExactlyOnceWith({ names: [CLAUDE_CODE_ROUTE_BUNDLE] })
    expect(listPlugins).not.toHaveBeenCalled()
    expect(controller.store.getSnapshot()).toEqual({
      phase: 'ready', views: { [CLAUDE_CODE_ROUTE_BUNDLE]: { installed: true, enabled: true, locked: false } },
      switching: null, outcome: null,
    })
  })

  it('reads again with each new use, naming every bundle once and the Loader entries only once a row has one', async () => {
    const { listBundles, listPlugins, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValueOnce(listed(bundle()))
    await controller.load()

    listBundles.mockResolvedValueOnce(listed(bundle(), acp(false)))
    controller.track([COPILOT_USE, { bundle: ACP, row: 'subagent-grok' }])
    await vi.waitFor(() => { expect(listBundles).toHaveBeenCalledTimes(2) })
    expect(listBundles).toHaveBeenLastCalledWith({ names: [CLAUDE_CODE_ROUTE_BUNDLE, ACP] })
    await vi.waitFor(() => { expect(controller.store.getSnapshot().views[COPILOT_KEY]).toBeDefined() })
    expect(listPlugins).not.toHaveBeenCalled()
    expect(controller.store.getSnapshot().views).toEqual({
      [CLAUDE_CODE_ROUTE_BUNDLE]: { installed: true, enabled: false, locked: false },
      [COPILOT_KEY]: { installed: true, enabled: false, locked: false },
      [`${ACP}#subagent-grok`]: { installed: true, enabled: false, locked: false },
    })

    // Tracking a use again reads nothing.
    controller.track([COPILOT])
    expect(listBundles).toHaveBeenCalledTimes(2)

    listBundles.mockResolvedValueOnce(listed(bundle(), acp(true)))
    listPlugins.mockResolvedValueOnce(listed(plugin(true)))
    await controller.load()
    expect(listPlugins).toHaveBeenCalledTimes(1)
    expect(controller.store.getSnapshot().views[COPILOT_KEY]).toEqual({ installed: true, enabled: true, locked: false })
  })

  it.each([
    ['not listed', [], null],
    ['missing without an install target', [bundle({ availability: 'missing' })], null],
    [
      'missing with an install target',
      [bundle({ availability: 'missing', installTarget: { spec: 'x@1.0.0', version: '1.0.0' } })],
      { installed: false, enabled: false, locked: false },
    ],
    ['locked', [bundle({ readOnlyReason: 'management-required' })], { installed: true, enabled: false, locked: true }],
  ] as const)('reads a bundle %s', async (_name, bundles, expected) => {
    const { listBundles, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValueOnce({ ok: true, value: [...bundles] })
    await controller.load()
    expect(controller.store.getSnapshot().views[CLAUDE_CODE_ROUTE_BUNDLE]).toEqual(expected)
  })

  it.each([
    ['runs while the bundle and the row run', acp(true), [plugin(true)], { installed: true, enabled: true, locked: false }],
    ['is off while its row is off', acp(true), [plugin(false)], { installed: true, enabled: false, locked: false }],
    ['is off while no entry carries the row', acp(true), [], { installed: true, enabled: false, locked: false }],
    [
      'is locked while its row is', acp(true), [plugin(true, 'unaddressable')],
      { installed: true, enabled: true, locked: true },
    ],
    [
      'is locked while its bundle is', acp(false, { readOnlyReason: 'management-required' }), [],
      { installed: true, enabled: false, locked: true },
    ],
  ] as const)('reads a use with a row that %s', async (_name, shared, plugins, expected) => {
    const { listBundles, listPlugins, controller, remote } = scripted([COPILOT])
    controller.attach(remote)
    listBundles.mockResolvedValueOnce(listed(shared))
    listPlugins.mockResolvedValueOnce({ ok: true, value: [...plugins] })
    await controller.load()
    expect(controller.store.getSnapshot().views[COPILOT_KEY]).toEqual(expected)
  })

  it('keeps the uses across a failed read of the bundles or the Loader entries, and reads again after a change', async () => {
    const { listBundles, listPlugins, controller, remote } = scripted([COPILOT])
    controller.attach(remote)
    listBundles.mockResolvedValueOnce(listed(acp(false)))
    await controller.load()
    listBundles.mockResolvedValueOnce(failed())
    controller.changed()
    expect(controller.store.getSnapshot().phase).toBe('ready')
    await vi.waitFor(() => { expect(controller.store.getSnapshot().phase).toBe('failed') })
    expect(controller.store.getSnapshot().views[COPILOT_KEY]).toEqual({ installed: true, enabled: false, locked: false })

    listBundles.mockResolvedValueOnce(listed(acp(true)))
    listPlugins.mockResolvedValueOnce(failed())
    await controller.load()
    expect(controller.store.getSnapshot().phase).toBe('failed')
    expect(controller.store.getSnapshot().views[COPILOT_KEY]).toEqual({ installed: true, enabled: false, locked: false })
  })

  it.each([
    ['applied', null],
    ['cancelled', null],
    ['restart-required', 'restart'],
    ['overridden', 'overridden'],
    ['failed', 'failed'],
  ] as const)('switches a bundle and reads it back after %s', async (application, outcome) => {
    const { listBundles, setBundleEnabled, setPluginEnabled, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValue(listed(bundle()))
    await controller.load()
    const answer = Promise.withResolvers<ChangeAnswer>()
    setBundleEnabled.mockReturnValueOnce(answer.promise)
    const switching = controller.setEnabled(ROUTE, true)
    expect(controller.store.getSnapshot()).toMatchObject({ switching: CLAUDE_CODE_ROUTE_BUNDLE, outcome: null })
    await controller.setEnabled(COPILOT, false)
    expect(setBundleEnabled).toHaveBeenCalledExactlyOnceWith(CLAUDE_CODE_ROUTE_BUNDLE, true)
    listBundles.mockResolvedValueOnce(listed(bundle({ enabled: application !== 'failed' })))
    answer.resolve(changed(application))
    await switching
    expect(setPluginEnabled).not.toHaveBeenCalled()
    expect(controller.store.getSnapshot()).toEqual({
      phase: 'ready', views: { [CLAUDE_CODE_ROUTE_BUNDLE]: { installed: true, enabled: application !== 'failed', locked: false } },
      switching: null, outcome: outcome === null ? null : { key: CLAUDE_CODE_ROUTE_BUNDLE, outcome },
    })
  })

  it('reports a switch that did not reach the Host as failed', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValue(listed(bundle()))
    setBundleEnabled.mockResolvedValueOnce(failed())
    await controller.setEnabled(ROUTE, true)
    expect(controller.store.getSnapshot()).toMatchObject({
      switching: null, outcome: { key: CLAUDE_CODE_ROUTE_BUNDLE, outcome: 'failed' },
    })
  })

  it('ends a switch as failed when the call that switches or reads back throws', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValue(listed(bundle()))
    await controller.load()
    setBundleEnabled.mockRejectedValueOnce(new Error('connection lost'))
    await controller.setEnabled(ROUTE, true)
    expect(controller.store.getSnapshot()).toMatchObject({
      phase: 'ready', switching: null, outcome: { key: CLAUDE_CODE_ROUTE_BUNDLE, outcome: 'failed' },
    })

    setBundleEnabled.mockResolvedValueOnce(changed('applied'))
    listBundles.mockImplementationOnce(() => { throw new Error('namespace gone') })
    await controller.setEnabled(ROUTE, true)
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'failed', switching: null, outcome: null })
  })

  describe('a use with a row', () => {
    function rowScript() {
      const script = scripted([COPILOT])
      script.controller.attach(script.remote)
      return script
    }

    it('selects the bundle, then turns on the row with the entry the read-back finds', async () => {
      const { listBundles, listPlugins, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      listBundles.mockResolvedValueOnce(listed(acp(false))).mockResolvedValueOnce(listed(acp(true)))
        .mockResolvedValue(listed(acp(true)))
      listPlugins.mockResolvedValue(listed(plugin(true)))
      setBundleEnabled.mockResolvedValueOnce(changed('applied', ACP))
      setPluginEnabled.mockResolvedValueOnce(changed('applied', COPILOT_ENTRY))
      await controller.setEnabled(COPILOT, true)
      expect(setBundleEnabled).toHaveBeenCalledExactlyOnceWith(ACP, true)
      expect(setPluginEnabled).toHaveBeenCalledExactlyOnceWith(COPILOT_ENTRY, true)
      expect(listBundles).toHaveBeenNthCalledWith(1, { names: [ACP] })
      expect(controller.store.getSnapshot()).toEqual({
        phase: 'ready', views: { [COPILOT_KEY]: { installed: true, enabled: true, locked: false } },
        switching: null, outcome: null,
      })
    })

    it('turns on only the row while the bundle already runs', async () => {
      const { listBundles, listPlugins, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      listBundles.mockResolvedValue(listed(acp(true)))
      listPlugins.mockResolvedValue(listed(plugin(false)))
      setPluginEnabled.mockResolvedValueOnce(changed('restart-required', COPILOT_ENTRY))
      await controller.setEnabled(COPILOT, true)
      expect(setBundleEnabled).not.toHaveBeenCalled()
      expect(setPluginEnabled).toHaveBeenCalledExactlyOnceWith(COPILOT_ENTRY, true)
      expect(controller.store.getSnapshot().outcome).toEqual({ key: COPILOT_KEY, outcome: 'restart' })
    })

    it('turns off only the row, because other CLIs run from the same bundle', async () => {
      const { listBundles, listPlugins, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      listBundles.mockResolvedValue(listed(acp(true)))
      listPlugins.mockResolvedValue(listed(plugin(true)))
      setPluginEnabled.mockResolvedValueOnce(changed('applied', COPILOT_ENTRY))
      await controller.setEnabled(COPILOT, false)
      expect(setBundleEnabled).not.toHaveBeenCalled()
      expect(setPluginEnabled).toHaveBeenCalledExactlyOnceWith(COPILOT_ENTRY, false)
    })

    it('does nothing to turn off a row whose bundle does not run', async () => {
      const { listBundles, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      listBundles.mockResolvedValue(listed(acp(false)))
      await controller.setEnabled(COPILOT, false)
      expect(setBundleEnabled).not.toHaveBeenCalled()
      expect(setPluginEnabled).not.toHaveBeenCalled()
      expect(controller.store.getSnapshot()).toMatchObject({ switching: null, outcome: null })
    })

    it('asks for a restart and another switch when the bundle applies only at the next start', async () => {
      const { listBundles, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      listBundles.mockResolvedValue(listed(acp(false)))
      setBundleEnabled.mockResolvedValueOnce(changed('restart-required', ACP))
      await controller.setEnabled(COPILOT, true)
      expect(setPluginEnabled).not.toHaveBeenCalled()
      expect(controller.store.getSnapshot().outcome).toEqual({ key: COPILOT_KEY, outcome: 'restart-then-switch' })
    })

    it.each([
      ['overridden', { key: COPILOT_KEY, outcome: 'overridden' }],
      ['cancelled', null],
      ['failed', { key: COPILOT_KEY, outcome: 'failed' }],
    ] as const)('stops after the bundle switch is %s', async (application, outcome) => {
      const { listBundles, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      listBundles.mockResolvedValue(listed(acp(false)))
      setBundleEnabled.mockResolvedValueOnce(changed(application, ACP))
      await controller.setEnabled(COPILOT, true)
      expect(setPluginEnabled).not.toHaveBeenCalled()
      expect(controller.store.getSnapshot().outcome).toEqual(outcome)
    })

    it.each([
      ['still has no entry for the row', listed(acp(false, { enabled: true }))],
      ['does not list the bundle', listed<BundleInfo>()],
      ['fails', failed<BundleInfo[]>()],
    ] as const)('fails without touching the row when the read after selecting the bundle %s', async (_name, after) => {
      const { listBundles, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      listBundles.mockResolvedValueOnce(listed(acp(false))).mockResolvedValueOnce(after)
        .mockResolvedValue(listed(acp(false)))
      setBundleEnabled.mockResolvedValueOnce(changed('applied', ACP))
      await controller.setEnabled(COPILOT, true)
      expect(setPluginEnabled).not.toHaveBeenCalled()
      expect(controller.store.getSnapshot().outcome).toEqual({ key: COPILOT_KEY, outcome: 'failed' })
    })

    it.each([
      ['waits for a restart', undefined, 'restart-then-switch'],
      ['failed to load', { code: 'operation-error' }, 'failed'],
    ] as const)('cannot turn on the row of a selected bundle that %s', async (_name, error, outcome) => {
      const { listBundles, setBundleEnabled, setPluginEnabled, controller } = rowScript()
      const selected = acp(false, { enabled: true, ...error === undefined ? {} : { error } })
      listBundles.mockResolvedValue(listed(selected))
      await controller.setEnabled(COPILOT, true)
      expect(setBundleEnabled).not.toHaveBeenCalled()
      expect(setPluginEnabled).not.toHaveBeenCalled()
      expect(controller.store.getSnapshot().outcome).toEqual({ key: COPILOT_KEY, outcome })
    })

    it('fails when the first read of the bundle finds nothing', async () => {
      const { listBundles, setBundleEnabled, controller } = rowScript()
      listBundles.mockResolvedValue(listed<BundleInfo>())
      await controller.setEnabled(COPILOT, true)
      expect(setBundleEnabled).not.toHaveBeenCalled()
      expect(controller.store.getSnapshot().outcome).toEqual({ key: COPILOT_KEY, outcome: 'failed' })
    })

    it.each([
      ['the first read', 0],
      ['the bundle switch', 1],
      ['the read after the bundle switch', 2],
    ] as const)('calls the Host no more once a detach lands during %s', async (_name, step) => {
      const { listBundles, listPlugins, setBundleEnabled, setPluginEnabled, controller, remote } = scripted([COPILOT])
      const detach = controller.attach(remote)
      const first = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
      const change = Promise.withResolvers<ChangeAnswer>()
      const after = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
      listBundles.mockReturnValueOnce(first.promise).mockReturnValueOnce(after.promise)
      setBundleEnabled.mockReturnValueOnce(change.promise)
      const pending = controller.setEnabled(COPILOT, true)
      first.resolve(listed(acp(false)))
      if (step > 0) await vi.waitFor(() => { expect(setBundleEnabled).toHaveBeenCalledTimes(1) })
      change.resolve(changed('applied', ACP))
      if (step > 1) await vi.waitFor(() => { expect(listBundles).toHaveBeenCalledTimes(2) })
      detach()
      after.resolve(listed(acp(true)))
      await pending
      expect(setBundleEnabled).toHaveBeenCalledTimes(step > 0 ? 1 : 0)
      expect(listBundles).toHaveBeenCalledTimes(step > 1 ? 2 : 1)
      expect(listPlugins).not.toHaveBeenCalled()
      expect(setPluginEnabled).not.toHaveBeenCalled()
      expect(controller.store.getSnapshot()).toEqual({ phase: 'unavailable', views: {}, switching: null, outcome: null })
    })
  })

  it('ends a switch only with the latest read, when a Host change supersedes the read after it', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValueOnce(listed(bundle()))
    await controller.load()
    const readBack = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    const latest = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    listBundles.mockReturnValueOnce(readBack.promise).mockReturnValueOnce(latest.promise)
    setBundleEnabled.mockResolvedValueOnce(changed('applied'))
    const seen: (boolean | undefined)[] = []
    controller.store.subscribe(() => {
      const { switching, views } = controller.store.getSnapshot()
      if (switching === null) seen.push(views[CLAUDE_CODE_ROUTE_BUNDLE]?.enabled)
    })
    const switching = controller.setEnabled(ROUTE, true)
    await vi.waitFor(() => { expect(listBundles).toHaveBeenCalledTimes(2) })
    controller.changed()
    expect(listBundles).toHaveBeenCalledTimes(3)
    readBack.resolve(listed(bundle({ enabled: true })))
    await readBack.promise
    await setImmediate()
    expect(controller.store.getSnapshot()).toMatchObject({
      switching: CLAUDE_CODE_ROUTE_BUNDLE, views: { [CLAUDE_CODE_ROUTE_BUNDLE]: { enabled: false } },
    })
    latest.resolve(listed(bundle({ enabled: true })))
    await switching
    expect(controller.store.getSnapshot()).toMatchObject({
      switching: null, views: { [CLAUDE_CODE_ROUTE_BUNDLE]: { enabled: true } },
    })
    expect(seen).toEqual([true])
  })

  it('settles both reads when a subscriber starts a later one while the first publishes its loading state', async () => {
    const { listBundles, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValueOnce(listed(bundle({ enabled: true }))).mockResolvedValueOnce(listed(bundle()))
    let nested: Promise<void> | undefined
    const unsubscribe = controller.store.subscribe(() => {
      unsubscribe()
      nested = controller.load()
    })
    await controller.load()
    await nested
    expect(listBundles).toHaveBeenCalledTimes(2)
    // The subscriber's read asked the Host first, but started later, so its answer stands.
    expect(controller.store.getSnapshot()).toMatchObject({
      phase: 'ready', views: { [CLAUDE_CODE_ROUTE_BUNDLE]: { enabled: true } },
    })
  })

  it('drops answers once its manager detaches, the read is superseded, or the plugin unloads', async () => {
    const { listBundles, listPlugins, setBundleEnabled, setPluginEnabled, controller, remote } = scripted()
    const detach = controller.attach(remote)
    const stale = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    listBundles.mockReturnValueOnce(stale.promise)
    const first = controller.load()
    listBundles.mockResolvedValueOnce(listed(bundle({ enabled: true })))
    await controller.load()
    stale.resolve(listed(bundle()))
    await first
    expect(controller.store.getSnapshot().views[CLAUDE_CODE_ROUTE_BUNDLE]).toEqual({ installed: true, enabled: true, locked: false })

    const change = Promise.withResolvers<ChangeAnswer>()
    setBundleEnabled.mockReturnValueOnce(change.promise)
    const pending = controller.setEnabled(ROUTE, false)
    detach()
    expect(controller.store.getSnapshot()).toEqual({ phase: 'unavailable', views: {}, switching: null, outcome: null })
    change.resolve(changed('applied'))
    await pending
    expect(controller.store.getSnapshot().phase).toBe('unavailable')

    const other = { listBundles: vi.fn<ActivationPluginManager['listBundles']>(), listPlugins, setBundleEnabled, setPluginEnabled }
    controller.attach(other)
    detach()
    expect(controller.store.getSnapshot().phase).toBe('idle')

    const reading = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    other.listBundles.mockReturnValueOnce(reading.promise)
    const read = controller.load()
    controller.dispose()
    reading.resolve(listed(bundle()))
    await read
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'loading', views: {} })
    await controller.load()
    expect(other.listBundles).toHaveBeenCalledTimes(1)
  })

  it('drops a switch whose read-back lands after a detach', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    const detach = controller.attach(remote)
    const readBack = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    listBundles.mockReturnValueOnce(readBack.promise)
    setBundleEnabled.mockResolvedValueOnce(changed('applied'))
    const pending = controller.setEnabled(ROUTE, true)
    await vi.waitFor(() => { expect(listBundles).toHaveBeenCalledTimes(1) })
    detach()
    readBack.resolve(listed(bundle({ enabled: true })))
    await pending
    expect(controller.store.getSnapshot()).toEqual({ phase: 'unavailable', views: {}, switching: null, outcome: null })
  })
})
