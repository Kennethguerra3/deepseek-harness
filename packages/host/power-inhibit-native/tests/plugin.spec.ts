/** Backend choice per operating system and its registration lifetime beside the real sleep hold service. */
import { Context, type Events } from '@deepseek-ai/cordis'
import PowerInhibit, { type PowerInhibitState } from '@deepseek-ai/dsh-power-inhibit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Native from '../src/index.ts'
import { platformBackend, registerPlatformBackend } from '../src/platform.ts'

/** The agent whose status the sleep hold service follows. */
type Agent = Parameters<Events['agent/status']>[0]['agent']

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.restoreAllMocks()
})

async function service() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(PowerInhibit, { enabled: true })
  return ctx
}

/** Resolve once the service publishes `state`. */
function reach(ctx: Context, state: PowerInhibitState): Promise<undefined> {
  const reached = Promise.withResolvers<undefined>()
  const dispose = ctx.on('power-inhibit/state', (next) => {
    if (next !== state) return
    dispose()
    reached.resolve(undefined)
  })
  return reached.promise
}

describe('power inhibit native backends', () => {
  it.each([
    ['win32', 'win32-power-request'],
    ['darwin', 'caffeinate'],
    ['linux', 'systemd-inhibit'],
  ] as const)('chooses the %s backend', (platform, name) => {
    expect(platformBackend(platform, 1, {})?.name).toBe(name)
  })

  it('has no backend for other systems, so the hold reports unsupported', async () => {
    expect(platformBackend('aix', 1, {})).toBeUndefined()
    const ctx = await service()
    await ctx.plugin({ inject: Native.inject, apply: (plugin: Context) => { registerPlatformBackend(plugin, 'aix', 1, {}) } })
    expect(ctx.powerInhibit.state).toBe('unsupported')
  })

  it('reports unsupported on Linux when no absolute PATH folder holds systemd-inhibit', async () => {
    const ctx = await service()
    const info = vi.spyOn(ctx.logger, 'info').mockImplementation(() => {})
    const env = { PATH: ':.:bin:./tools' }
    await ctx.plugin({ inject: Native.inject, apply: (plugin: Context) => { registerPlatformBackend(plugin, 'linux', 1, env) } })
    expect(ctx.powerInhibit.state).toBe('idle')

    const unsupported = reach(ctx, 'unsupported')
    ctx.emit('agent/status', { agent: { status: 'running' } as Partial<Agent> as Agent, status: 'running' })
    await unsupported
    expect(info).toHaveBeenCalledWith(
      'power-inhibit: %s cannot prevent sleep on this computer: %s', 'systemd-inhibit', 'systemd-inhibit is not installed',
    )
  })

  it('registers this computer\'s backend while the plugin runs', async () => {
    const ctx = await service()
    const fiber = await ctx.plugin(Native)
    expect(ctx.powerInhibit.state)
      .toBe(platformBackend(process.platform, process.pid, process.env) === undefined ? 'unsupported' : 'idle')
    await fiber.dispose()
    expect(ctx.powerInhibit.state).toBe('unsupported')
  })
})
