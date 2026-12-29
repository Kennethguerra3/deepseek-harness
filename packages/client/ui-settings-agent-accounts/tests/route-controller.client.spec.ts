/** The Claude Code route's switch: its bundle read, each switch outcome, and answers dropped after a detach or unload. */
import { setImmediate } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { BundleInfo, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import {
  CLAUDE_CODE_ROUTE_BUNDLE, ClaudeCodeRouteController, type RoutePluginManager,
} from '../src/client/claude-code-route-controller.ts'

type ChangeAnswer = Awaited<ReturnType<RoutePluginManager['setBundleEnabled']>>
type Application = Extract<ChangeAnswer, { ok: true }>['value']['application']

function bundle(overrides: Partial<BundleInfo> = {}): BundleInfo {
  return {
    name: CLAUDE_CODE_ROUTE_BUNDLE, official: true, availability: 'installation', enabled: false, installed: true,
    optional: true, removable: false, rows: [], overrides: [], ...overrides,
  }
}

function listed(...bundles: BundleInfo[]): RemoteResult<BundleInfo[]> {
  return { ok: true, value: bundles }
}

function changed(application: Application): ChangeAnswer {
  return { ok: true, value: { changed: true, application, stage: 'enable', target: CLAUDE_CODE_ROUTE_BUNDLE } }
}

function failed<T>(): RemoteResult<T> {
  return { ok: false, error: new RemoteError('gateway/internal', 'offline', {}) }
}

function scripted() {
  const listBundles = vi.fn<RoutePluginManager['listBundles']>()
  const setBundleEnabled = vi.fn<RoutePluginManager['setBundleEnabled']>()
  const controller = new ClaudeCodeRouteController()
  return { listBundles, setBundleEnabled, controller, remote: { listBundles, setBundleEnabled } }
}

describe('ClaudeCodeRouteController', () => {
  it('reads nothing until a plugin manager attaches and something asks, then reads only the route bundle', async () => {
    const { listBundles, controller, remote } = scripted()
    controller.ensure()
    controller.changed()
    await controller.load()
    await controller.setEnabled(true)
    expect(controller.store.getSnapshot().phase).toBe('unavailable')
    expect(listBundles).not.toHaveBeenCalled()

    controller.attach(remote)
    expect(controller.store.getSnapshot().phase).toBe('idle')
    controller.changed()
    expect(listBundles).not.toHaveBeenCalled()
    listBundles.mockResolvedValueOnce(listed(bundle({ enabled: true })))
    controller.ensure()
    expect(controller.store.getSnapshot().phase).toBe('loading')
    controller.ensure()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().phase).toBe('ready') })
    expect(listBundles).toHaveBeenCalledExactlyOnceWith({ names: [CLAUDE_CODE_ROUTE_BUNDLE] })
    expect(controller.store.getSnapshot()).toEqual({
      phase: 'ready', bundle: { enabled: true, locked: false }, switching: false, outcome: null,
    })
  })

  it.each([
    ['not listed', [], null],
    ['missing', [bundle({ availability: 'missing' })], null],
    ['locked', [bundle({ readOnlyReason: 'management-required' })], { enabled: false, locked: true }],
  ] as const)('reads a bundle %s', async (_name, bundles, expected) => {
    const { listBundles, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValueOnce(listed(...bundles))
    await controller.load()
    expect(controller.store.getSnapshot().bundle).toEqual(expected)
  })

  it('keeps the bundle across a failed read and reads again after a change', async () => {
    const { listBundles, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValueOnce(listed(bundle()))
    await controller.load()
    listBundles.mockResolvedValueOnce(failed())
    controller.changed()
    expect(controller.store.getSnapshot().phase).toBe('ready')
    await vi.waitFor(() => { expect(controller.store.getSnapshot().phase).toBe('failed') })
    expect(controller.store.getSnapshot().bundle).toEqual({ enabled: false, locked: false })
  })

  it.each([
    ['applied', null],
    ['cancelled', null],
    ['restart-required', 'restart'],
    ['overridden', 'overridden'],
    ['failed', 'failed'],
  ] as const)('switches the route and reads it back after %s', async (application, outcome) => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValue(listed(bundle()))
    await controller.load()
    const answer = Promise.withResolvers<ChangeAnswer>()
    setBundleEnabled.mockReturnValueOnce(answer.promise)
    const switching = controller.setEnabled(true)
    expect(controller.store.getSnapshot()).toMatchObject({ switching: true, outcome: null })
    await controller.setEnabled(false)
    expect(setBundleEnabled).toHaveBeenCalledExactlyOnceWith(CLAUDE_CODE_ROUTE_BUNDLE, true)
    listBundles.mockResolvedValueOnce(listed(bundle({ enabled: application !== 'failed' })))
    answer.resolve(changed(application))
    await switching
    expect(controller.store.getSnapshot()).toEqual({
      phase: 'ready', bundle: { enabled: application !== 'failed', locked: false }, switching: false, outcome,
    })
  })

  it('reports a switch that did not reach the Host as failed', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValue(listed(bundle()))
    setBundleEnabled.mockResolvedValueOnce(failed())
    await controller.setEnabled(true)
    expect(controller.store.getSnapshot()).toMatchObject({ switching: false, outcome: 'failed' })
  })

  it('ends a switch as failed when the call that switches or reads back throws', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    controller.attach(remote)
    listBundles.mockResolvedValue(listed(bundle()))
    await controller.load()
    setBundleEnabled.mockRejectedValueOnce(new Error('connection lost'))
    await controller.setEnabled(true)
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'ready', switching: false, outcome: 'failed' })

    setBundleEnabled.mockResolvedValueOnce(changed('applied'))
    listBundles.mockImplementationOnce(() => { throw new Error('namespace gone') })
    await controller.setEnabled(true)
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'failed', switching: false, outcome: null })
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
      const { switching, bundle: shown } = controller.store.getSnapshot()
      if (!switching) seen.push(shown?.enabled)
    })
    const switching = controller.setEnabled(true)
    await vi.waitFor(() => { expect(listBundles).toHaveBeenCalledTimes(2) })
    controller.changed()
    expect(listBundles).toHaveBeenCalledTimes(3)
    readBack.resolve(listed(bundle({ enabled: true })))
    await readBack.promise
    await setImmediate()
    expect(controller.store.getSnapshot()).toMatchObject({ switching: true, bundle: { enabled: false } })
    latest.resolve(listed(bundle({ enabled: true })))
    await switching
    expect(controller.store.getSnapshot()).toMatchObject({ switching: false, bundle: { enabled: true } })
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
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'ready', bundle: { enabled: true } })
  })

  it('drops answers once its manager detaches, the read is superseded, or the plugin unloads', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    const detach = controller.attach(remote)
    const stale = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    listBundles.mockReturnValueOnce(stale.promise)
    const first = controller.load()
    listBundles.mockResolvedValueOnce(listed(bundle({ enabled: true })))
    await controller.load()
    stale.resolve(listed(bundle()))
    await first
    expect(controller.store.getSnapshot().bundle).toEqual({ enabled: true, locked: false })

    const change = Promise.withResolvers<ChangeAnswer>()
    setBundleEnabled.mockReturnValueOnce(change.promise)
    const pending = controller.setEnabled(false)
    detach()
    expect(controller.store.getSnapshot()).toEqual({ phase: 'unavailable', bundle: null, switching: false, outcome: null })
    change.resolve(changed('applied'))
    await pending
    expect(controller.store.getSnapshot().phase).toBe('unavailable')

    const other = { listBundles: vi.fn<RoutePluginManager['listBundles']>(), setBundleEnabled }
    controller.attach(other)
    detach()
    expect(controller.store.getSnapshot().phase).toBe('idle')

    const reading = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    other.listBundles.mockReturnValueOnce(reading.promise)
    const read = controller.load()
    controller.dispose()
    reading.resolve(listed(bundle()))
    await read
    expect(controller.store.getSnapshot()).toMatchObject({ phase: 'loading', bundle: null })
    await controller.load()
    expect(other.listBundles).toHaveBeenCalledTimes(1)
  })

  it('drops a switch whose read-back lands after a detach', async () => {
    const { listBundles, setBundleEnabled, controller, remote } = scripted()
    const detach = controller.attach(remote)
    const readBack = Promise.withResolvers<RemoteResult<BundleInfo[]>>()
    listBundles.mockReturnValueOnce(readBack.promise)
    setBundleEnabled.mockResolvedValueOnce(changed('applied'))
    const pending = controller.setEnabled(true)
    await vi.waitFor(() => { expect(listBundles).toHaveBeenCalledTimes(1) })
    detach()
    readBack.resolve(listed(bundle({ enabled: true })))
    await pending
    expect(controller.store.getSnapshot()).toEqual({ phase: 'unavailable', bundle: null, switching: false, outcome: null })
  })
})
