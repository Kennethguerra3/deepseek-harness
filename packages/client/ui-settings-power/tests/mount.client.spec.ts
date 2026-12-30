/**
 * Sleep hold row registration: the Remote mount, the General row that lives while the Host serves the `power-inhibit`
 * form, the switch write, the state stream, and unload.
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'
import { NS } from '../src/client/locales.ts'
import { inject, mountPowerUi, POWER_INHIBIT_ENTRY } from '../src/client/mount.ts'
import { PowerRow, type PowerRowInjected, type PowerWrite } from '../src/client/PowerRow.tsx'
import type { PowerInhibitSettings } from '../src/types.ts'
import { feed, type FedStream } from './fed-stream.client.ts'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-client-ui-settings-power', descriptors: [] }
const SLOT = 'settings.general.group.interaction.item'

function isRowFace(value: Record<string, unknown>): value is Record<string, unknown> & PowerRowInjected {
  return typeof value.setEnabled === 'function' && typeof value.hooks === 'object'
}

/** Settings forms whose served namespaces the test switches on and off. */
function forms(failure?: Error) {
  const form = stubConfigForm<PowerInhibitSettings>()
  const names: string[] = []
  let register: ((served: ReadonlySet<string>) => () => void) | undefined
  let off: (() => void) | undefined
  const watched: string[][] = []
  const service = {
    get: (name: string) => {
      if (failure !== undefined) throw failure
      names.push(name)
      return form.scope
    },
    whileServed: (namespaces: readonly string[], next: (served: ReadonlySet<string>) => () => void) => {
      watched.push([...namespaces])
      register = next
      return () => {
        off?.()
        off = undefined
        register = undefined
      }
    },
  }
  return {
    form,
    names,
    watched,
    service,
    serve: (): void => { off = register?.(new Set([POWER_INHIBIT_ENTRY])) },
    withdraw: (): void => {
      off?.()
      off = undefined
    },
  }
}

async function base(failure?: Error) {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  const mounted: TypertRemoteContribution[] = []
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      mounted.push(contribution)
      return unmount
    }
  }
  new Remote()
  const streams: FedStream[] = []
  const powerInhibitUi = {
    follow: vi.fn((signal: AbortSignal) => {
      const stream = feed(signal)
      streams.push(stream)
      return stream
    }),
  }
  ctx.provide('remote:powerInhibitUi', powerInhibitUi)
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.locale.setLocale('en')
  const settings = forms(failure)
  ctx.provide('configForms', settings.service as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: { [SLOT]: { kind: 'list', scope: 'root' } } } as never, () => null)
  return { ctx, unmount, mounted, streams, powerInhibitUi, settings }
}

async function fixture() {
  const b = await base()
  let dispose: (() => Promise<void>) | undefined
  await b.ctx.plugin({ inject: [...inject], apply: async (plugin: Context) => { dispose = await mountPowerUi(plugin, REMOTE) } })
  if (dispose === undefined) throw new Error('the row did not mount')
  const entry = () => b.ctx.slots.entries(SLOT).find(candidate => candidate.component === PowerRow)
  const face = (): PowerRowInjected => {
    const value = entry()?.inject?.()
    if (value === undefined || !isRowFace(value)) throw new Error('the row has no face')
    return value
  }
  return { ...b, dispose, entry, face }
}

/**
 * Wait until a store shows a value.
 * @param store - store to watch.
 * @param value - value to wait for.
 * @returns a promise settled once the store holds the value.
 */
function until<T>(store: ObservableSnapshot<T>, value: T): Promise<undefined> {
  const reached = Promise.withResolvers<undefined>()
  const stop = store.subscribe(() => {
    if (store.getSnapshot() !== value) return
    stop()
    reached.resolve(undefined)
  })
  return reached.promise
}

describe('mountPowerUi', () => {
  it('declares the browser services it needs', () => {
    expect(inject).toEqual(['remote', 'slots', 'locale', 'configForms'])
  })

  it('adds the Interaction row only while the Host serves the power-inhibit form, and opens no stream on its own', async () => {
    const f = await fixture()
    expect(f.mounted).toEqual([REMOTE])
    expect(f.settings.names).toEqual([POWER_INHIBIT_ENTRY])
    expect(f.settings.watched).toEqual([[POWER_INHIBIT_ENTRY]])
    expect(f.entry()).toBeUndefined()
    f.settings.serve()
    expect(f.entry()).toMatchObject({ options: { id: POWER_INHIBIT_ENTRY, order: 30 }, locale: NS })
    expect(f.face().hooks.setting).toBe(f.settings.form.scope)
    f.settings.withdraw()
    expect(f.entry()).toBeUndefined()
    f.settings.serve()
    expect(f.entry()).toBeDefined()
    expect(f.powerInhibitUi.follow).not.toHaveBeenCalled()
    await f.dispose()
  })

  it('writes the switch through the form and reports a refused or failed save', async () => {
    const f = await fixture()
    f.settings.serve()
    const face = f.face()
    const { hooks } = face
    expect(hooks.write.getSnapshot()).toBe<PowerWrite>('saved')

    let settled = until(hooks.write, 'saved')
    face.setEnabled(true)
    expect(hooks.write.getSnapshot()).toBe('saving')
    face.setEnabled(false)
    await settled
    expect(f.settings.form.set).toHaveBeenCalledOnce()
    expect(f.settings.form.set).toHaveBeenCalledWith('enabled', true)

    f.settings.form.set.mockResolvedValueOnce(false)
    settled = until(hooks.write, 'refused')
    face.setEnabled(false)
    await settled

    f.settings.form.set.mockRejectedValueOnce(new Error('connection lost'))
    settled = until(hooks.write, 'refused')
    face.setEnabled(false)
    expect(hooks.write.getSnapshot()).toBe('saving')
    await settled
    expect(f.settings.form.set).toHaveBeenCalledTimes(3)
    await f.dispose()
  })

  it('follows the Host state while the row is read, again after a connection reset, and stops on unload', async () => {
    const f = await fixture()
    f.settings.serve()
    const { hold } = f.face().hooks
    expect(f.face().hooks.hold).toBe(hold)
    const shown = Promise.withResolvers<undefined>()
    const stop = hold.subscribe(() => { shown.resolve(undefined) })
    expect(f.powerInhibitUi.follow).toHaveBeenCalledOnce()
    f.streams[0]?.push('active')
    await shown.promise
    expect(hold.getSnapshot()).toEqual({ state: 'active' })
    f.ctx.emit('connection/reset')
    expect(f.streams[0]?.disposed).toHaveBeenCalledOnce()
    expect(f.powerInhibitUi.follow).toHaveBeenCalledTimes(2)
    await f.dispose()
    expect(f.streams[1]?.signal.aborted).toBe(true)
    expect(f.unmount).toHaveBeenCalledOnce()
    expect(f.entry()).toBeUndefined()
    f.ctx.emit('connection/reset')
    expect(f.powerInhibitUi.follow).toHaveBeenCalledTimes(2)
    stop()
    f.ctx.locale.register(NS, 'en', {})()
  })

  it('unmounts the Remote and frees its copy when the row cannot be registered', async () => {
    const b = await base(new Error('forms failed'))
    const fiber = b.ctx.plugin({ inject: [...inject], apply: (plugin: Context) => mountPowerUi(plugin, REMOTE) })
    await expect(fiber).rejects.toThrow('forms failed')
    expect(b.unmount).toHaveBeenCalledOnce()
    expect(b.ctx.slots.entries(SLOT)).toEqual([])
    b.ctx.locale.register(NS, 'en', {})()
  })
})

describe('apply', () => {
  it('mounts the generated Remote contribution', async () => {
    const b = await base()
    let dispose: (() => Promise<void>) | undefined
    await b.ctx.plugin({ inject: [...inject], apply: async (plugin: Context) => { dispose = await apply(plugin) } })
    expect(b.mounted).toHaveLength(1)
    expect(b.mounted[0]).toMatchObject({ package: '@deepseek-ai/dsh-client-ui-settings-power' })
    await dispose?.()
    expect(b.unmount).toHaveBeenCalledOnce()
  })
})
