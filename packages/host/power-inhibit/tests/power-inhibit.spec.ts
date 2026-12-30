/**
 * Sleep hold driven by agent activity: one hold for any number of running agents, released when every agent is idle
 * or waits for the person, when the setting turns off, when the backend leaves, or when the plugin stops. Failures
 * never stop a session.
 */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { Agent, AgentPauseId, AgentStatus } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PowerInhibit, {
  PowerInhibitError,
  type PowerInhibitBackend,
  type PowerInhibitState,
} from '../src/index.ts'
import { POWER_INHIBIT_REASON } from '../src/reason.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  vi.restoreAllMocks()
})

/** A taken hold, with its release spy and the backend's loss callback. */
interface FakeLock {
  readonly release: ReturnType<typeof vi.fn<() => Promise<void>>>
  readonly lose: (cause: Error) => void
}

/** Backend whose holds the test inspects; `next` replaces the result of the following acquisition. */
function fakeBackend(name = 'fake') {
  const locks: FakeLock[] = []
  const next: Array<(lose: (cause: Error) => void) => Promise<void>> = []
  const backend = {
    name,
    acquire: vi.fn(async (_reason: string, onLost: (cause: Error) => void) => {
      await next.shift()?.(onLost)
      const lock: FakeLock = { release: vi.fn(async () => {}), lose: onLost }
      locks.push(lock)
      return lock
    }),
  } satisfies PowerInhibitBackend
  return { backend, locks, next }
}

function agent(status: AgentStatus = 'idle'): Agent {
  return { status } as Partial<Agent> as Agent
}

async function setup(enabled: boolean | undefined, agents: Agent[] = []) {
  const ctx = new Context()
  contexts.push(ctx)
  if (agents.length > 0) ctx.provide('agents', { list: () => agents } as Partial<Context['agents']> as Context['agents'])
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const info = vi.spyOn(ctx.logger, 'info').mockImplementation(() => {})
  const fiber = await ctx.plugin(PowerInhibit, enabled === undefined ? {} : { enabled })
  const states: PowerInhibitState[] = []
  ctx.on('power-inhibit/state', (state) => { states.push(state) })
  return { ctx, fiber, warn, info, states, service: ctx.powerInhibit }
}

function status(ctx: Context, target: Agent, next: AgentStatus): void {
  ctx.emit('agent/status', { agent: target, status: next })
}

/** Resolve once the service publishes `state`, or at once when it already reports it. */
function reach(ctx: Context, state: PowerInhibitState): Promise<undefined> {
  const reached = Promise.withResolvers<undefined>()
  if (ctx.powerInhibit.state === state) reached.resolve(undefined)
  const dispose = ctx.on('power-inhibit/state', (next) => {
    if (next !== state) return
    dispose()
    reached.resolve(undefined)
  })
  return reached.promise
}

describe('power inhibit', () => {
  it('is off by default and takes no hold while an agent runs', async () => {
    const { ctx, service } = await setup(undefined)
    const { backend } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    status(ctx, agent(), 'running')

    expect(service.state).toBe('disabled')
    expect(backend.acquire).not.toHaveBeenCalled()
  })

  it('turns off the automatic settings page, since the switch has its own row', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const withdraw = vi.fn()
    const configure = vi.fn((_presentation: { auto?: boolean }) => withdraw)
    ctx.provide('settings', { configure } as Partial<Context['settings']> as Context['settings'])
    const fiber = await ctx.plugin(PowerInhibit, {})
    expect(configure).toHaveBeenCalledExactlyOnceWith({ auto: false }, fiber)
    await fiber.dispose()
    expect(withdraw).toHaveBeenCalledOnce()
  })

  it('reports unsupported until a backend registers', async () => {
    const { ctx, service, states } = await setup(true)
    expect(service.state).toBe('unsupported')
    const { backend } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    expect(service.state).toBe('idle')
    expect(states).toEqual(['idle'])
  })

  it('takes one hold for two running agents and releases it once both are idle', async () => {
    const { ctx, service, states } = await setup(true)
    const { backend, locks } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    const first = agent()
    const second = agent()

    status(ctx, first, 'running')
    status(ctx, second, 'running')
    await reach(ctx, 'active')
    expect(backend.acquire).toHaveBeenCalledExactlyOnceWith(POWER_INHIBIT_REASON, expect.any(Function))

    status(ctx, first, 'idle')
    expect(locks[0]!.release).not.toHaveBeenCalled()
    status(ctx, second, 'idle')
    expect(locks[0]!.release).toHaveBeenCalledOnce()
    expect(service.state).toBe('idle')
    expect(states).toEqual(['idle', 'active', 'idle'])
  })

  it('counts a running subagent while its parent is idle', async () => {
    const { ctx, service } = await setup(true)
    const { backend, locks } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    const parent = agent()
    const subagent = agent()

    status(ctx, parent, 'running')
    status(ctx, subagent, 'running')
    await reach(ctx, 'active')
    status(ctx, parent, 'idle')
    expect(service.state).toBe('active')
    ctx.emit('agent/disposed', { agent: subagent })
    expect(locks[0]!.release).toHaveBeenCalledOnce()
    expect(service.state).toBe('idle')
  })

  it('lets the computer sleep while the only running agent waits for the person', async () => {
    const { ctx, service } = await setup(true)
    const { backend, locks } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    const waiting = agent()
    const approval = 'approval' as AgentPauseId
    const question = 'question' as AgentPauseId

    status(ctx, waiting, 'running')
    await reach(ctx, 'active')
    ctx.emit('agent/paused', { agent: waiting, id: approval })
    ctx.emit('agent/paused', { agent: waiting, id: question })
    expect(locks[0]!.release).toHaveBeenCalledOnce()
    ctx.emit('agent/resumed', { agent: waiting, id: approval })
    expect(service.state).toBe('idle')
    ctx.emit('agent/resumed', { agent: waiting, id: question })
    await reach(ctx, 'active')
    expect(backend.acquire).toHaveBeenCalledTimes(2)

    // A resume after the agent left and for an agent never seen changes nothing.
    status(ctx, waiting, 'idle')
    ctx.emit('agent/resumed', { agent: waiting, id: question })
    ctx.emit('agent/resumed', { agent: agent(), id: approval })
    expect(service.state).toBe('idle')
    expect(backend.acquire).toHaveBeenCalledTimes(2)
  })

  it('forgets an agent that ends a pause after its run ended', async () => {
    const { ctx, service } = await setup(true)
    const { backend } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    const late = agent()
    const pause = 'late' as AgentPauseId

    ctx.emit('agent/paused', { agent: late, id: pause })
    ctx.emit('agent/resumed', { agent: late, id: pause })
    status(ctx, late, 'running')
    await reach(ctx, 'active')
    expect(backend.acquire).toHaveBeenCalledOnce()
  })

  it('takes the hold for agents that were already running when it loaded', async () => {
    const running = agent('running')
    const { ctx, service } = await setup(true, [running, agent('idle')])
    const { backend, locks } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    await reach(ctx, 'active')
    status(ctx, running, 'idle')
    expect(locks[0]!.release).toHaveBeenCalledOnce()
  })

  it('releases the hold when the plugin stops and takes none afterwards', async () => {
    const { ctx, fiber, service, states } = await setup(true)
    const { backend, locks } = fakeBackend()
    service.registerBackend(backend)
    const running = agent()
    status(ctx, running, 'running')
    await reach(ctx, 'active')

    await fiber.dispose()
    expect(locks[0]!.release).toHaveBeenCalledOnce()
    status(ctx, running, 'running')
    expect(backend.acquire).toHaveBeenCalledOnce()
    expect(states).toEqual(['idle', 'active'])
  })

  it('finishes an acquisition in flight and releases it when the plugin stops', async () => {
    const { ctx, fiber, service } = await setup(true)
    const { backend, locks, next } = fakeBackend()
    const gate = Promise.withResolvers<undefined>()
    next.push(async () => { await gate.promise })
    service.registerBackend(backend)
    status(ctx, agent(), 'running')

    const stopped = fiber.dispose()
    gate.resolve(undefined)
    await stopped
    expect(locks[0]!.release).toHaveBeenCalledOnce()
  })

  it('releases the hold when its backend unregisters, and accepts another backend', async () => {
    const { ctx, service } = await setup(true)
    const first = fakeBackend('first')
    const unregister = service.registerBackend(first.backend)
    status(ctx, agent(), 'running')
    await reach(ctx, 'active')

    expect(() => service.registerBackend(fakeBackend('second').backend)).toThrow(expect.objectContaining({
      name: 'PowerInhibitError',
      code: 'POWER_INHIBIT_BACKEND_DUPLICATE',
      message: 'power-inhibit: backend "second" cannot register while "first" is registered',
    }))
    await unregister()
    expect(first.locks[0]!.release).toHaveBeenCalledOnce()
    expect(service.state).toBe('unsupported')
    await unregister()

    const second = fakeBackend('second')
    ctx.effect(() => service.registerBackend(second.backend))
    await reach(ctx, 'active')
    expect(second.backend.acquire).toHaveBeenCalledOnce()
  })

  it('keeps sessions running when the backend fails, shows failed, and retries on the next run', async () => {
    const { ctx, service, warn } = await setup(true)
    const { backend, next } = fakeBackend()
    const denied = new Error('access denied')
    next.push(async () => { throw denied })
    ctx.effect(() => service.registerBackend(backend))
    const running = agent()
    const other = agent()

    status(ctx, running, 'running')
    await reach(ctx, 'failed')
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'power-inhibit: fake could not prevent sleep; sessions keep running and the computer may sleep', denied,
    )
    // The same run does not retry, and the failure stays visible after it ends.
    status(ctx, other, 'running')
    status(ctx, other, 'idle')
    status(ctx, running, 'idle')
    expect(backend.acquire).toHaveBeenCalledOnce()
    expect(service.state).toBe('failed')

    status(ctx, running, 'running')
    await reach(ctx, 'active')
    expect(backend.acquire).toHaveBeenCalledTimes(2)
  })

  it('stops asking a backend that reports no working mechanism', async () => {
    const { ctx, service, info } = await setup(true)
    const { backend, next } = fakeBackend('systemd-inhibit')
    next.push(async () => {
      throw new PowerInhibitError('systemd-inhibit is not installed', 'POWER_INHIBIT_UNSUPPORTED')
    })
    ctx.effect(() => service.registerBackend(backend))
    const running = agent()

    status(ctx, running, 'running')
    await reach(ctx, 'unsupported')
    expect(info).toHaveBeenCalledWith(
      'power-inhibit: %s cannot prevent sleep on this computer: %s', 'systemd-inhibit', 'systemd-inhibit is not installed',
    )
    status(ctx, running, 'idle')
    status(ctx, running, 'running')
    expect(backend.acquire).toHaveBeenCalledOnce()
  })

  it('reports a hold that ends on its own and takes a new one on the next run', async () => {
    const { ctx, service, warn } = await setup(true)
    const { backend, locks } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    const running = agent()
    status(ctx, running, 'running')
    await reach(ctx, 'active')

    const exited = new Error('caffeinate exited with code 1')
    locks[0]!.lose(exited)
    locks[0]!.lose(exited)
    expect(service.state).toBe('failed')
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'power-inhibit: the sleep hold ended on its own; sessions keep running and the computer may sleep', exited,
    )
    expect(locks[0]!.release).not.toHaveBeenCalled()

    status(ctx, running, 'idle')
    status(ctx, running, 'running')
    await reach(ctx, 'active')
    expect(backend.acquire).toHaveBeenCalledTimes(2)
  })

  it('releases a hold that ended while it was being taken', async () => {
    const { ctx, fiber, service, states } = await setup(true)
    const { backend, locks, next } = fakeBackend()
    next.push(async (lose) => { lose(new Error('helper exited early')) })
    service.registerBackend(backend)

    status(ctx, agent(), 'running')
    await reach(ctx, 'failed')
    // Stopping waits for the acquisition, which releases the lost hold exactly once.
    await fiber.dispose()
    expect(locks[0]!.release).toHaveBeenCalledOnce()
    expect(states).toEqual(['idle', 'failed'])
  })

  it('ignores a loss reported while its hold is being released', async () => {
    const { ctx, service, warn } = await setup(true)
    const { backend, locks } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    const running = agent()
    status(ctx, running, 'running')
    await reach(ctx, 'active')

    status(ctx, running, 'idle')
    locks[0]!.lose(new Error('terminated by release'))
    expect(service.state).toBe('idle')
    expect(warn).not.toHaveBeenCalled()
  })

  it('logs a failed release and stays usable', async () => {
    const { ctx, service, warn } = await setup(true)
    const { backend, locks } = fakeBackend()
    ctx.effect(() => service.registerBackend(backend))
    const running = agent()
    status(ctx, running, 'running')
    await reach(ctx, 'active')
    const refused = new Error('PowerClearRequest failed')
    locks[0]!.release.mockRejectedValueOnce(refused)

    status(ctx, running, 'idle')
    status(ctx, running, 'running')
    await reach(ctx, 'active')
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'power-inhibit: releasing the sleep hold failed; the computer may stay awake until dsh exits', refused,
    )
    expect(backend.acquire).toHaveBeenCalledTimes(2)
  })
})

describe('power inhibit through the Loader', () => {
  let constructed = 0

  /** Counts constructions, so a remount is visible. */
  class CountedPowerInhibit extends PowerInhibit {
    constructor(...args: ConstructorParameters<typeof PowerInhibit>) {
      super(...args)
      constructed++
    }
  }

  async function compose(enabled: boolean) {
    constructed = 0
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Loader)
    ctx.loader.builtins['power-inhibit'] = CountedPowerInhibit
    const id = await ctx.loader.create({ name: 'cordis:power-inhibit', config: { enabled } })
    await ctx.loader.await()
    const { backend, locks } = fakeBackend()
    ctx.effect(() => ctx.powerInhibit.registerBackend(backend))
    return { ctx, id, backend, locks }
  }

  it('applies the live setting without remounting the service', async () => {
    const { ctx, id, backend, locks } = await compose(true)
    const running = agent()
    status(ctx, running, 'running')
    await reach(ctx, 'active')

    await ctx.loader.update(id, { config: { enabled: false } })
    expect(constructed).toBe(1)
    expect(locks[0]!.release).toHaveBeenCalledOnce()
    expect(ctx.powerInhibit.state).toBe('disabled')

    await ctx.loader.update(id, { config: { enabled: true } })
    await reach(ctx, 'active')
    expect(backend.acquire).toHaveBeenCalledTimes(2)
  })

  it('clears a failure when the setting turns off', async () => {
    const { ctx, id, locks } = await compose(true)
    const running = agent()
    status(ctx, running, 'running')
    await reach(ctx, 'active')
    vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    locks[0]!.lose(new Error('lost'))
    expect(ctx.powerInhibit.state).toBe('failed')

    await ctx.loader.update(id, { config: { enabled: false } })
    await ctx.loader.update(id, { config: { enabled: true } })
    await reach(ctx, 'active')
  })

  it('releases the hold when the entry is removed', async () => {
    const { ctx, id, locks } = await compose(true)
    status(ctx, agent(), 'running')
    await reach(ctx, 'active')

    ctx.loader.remove(id)
    await ctx.loader.await()
    expect(locks[0]!.release).toHaveBeenCalledOnce()
  })
})
