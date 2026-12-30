/**
 * Keeps the computer where dsh runs out of automatic sleep while an agent runs, through one registered platform
 * backend. Off by default.
 *
 * @module @deepseek-ai/dsh-power-inhibit
 */
import { Service, type Context, type Volatile } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import type { Agent, AgentPauseId } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-settings'
import { PowerInhibitError } from './errors.ts'
import { POWER_INHIBIT_REASON } from './reason.ts'
import type { PowerInhibitBackend, PowerInhibitLock, PowerInhibitState } from './types.ts'

export type * from './types.ts'
export { PowerInhibitError, type PowerInhibitErrorCode } from './errors.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Sleep hold driven by agent activity, behind the `power-inhibit` Loader entry. */
    powerInhibit: PowerInhibit
  }

  interface Events {
    /**
     * The sleep hold state changed.
     * @param state - the state just entered.
     * @mode emit
     */
    'power-inhibit/state'(state: PowerInhibitState): void
  }
}

/** Live switch for the sleep hold. */
export interface Config {
  /** Whether a running session keeps the computer awake; off by default because it costs laptop battery. */
  enabled: Volatile<boolean>
}

/** Whether one agent keeps the computer busy: it runs and waits for no person. */
interface AgentActivity {
  running: boolean
  readonly pauses: Set<AgentPauseId>
}

/** One taken hold; `lost` turns true once the backend reports that the hold ended on its own. */
interface Hold {
  lock: PowerInhibitLock | undefined
  lost: boolean
}

type Step =
  | { readonly kind: 'acquire'; readonly backend: PowerInhibitBackend }
  | { readonly kind: 'release'; readonly hold: Hold }

/**
 * Takes one hold while any agent runs and waits for no person, and releases it when every agent is idle or waiting,
 * when the setting turns off, or when the plugin stops. A failed hold never stops a session.
 */
export default class PowerInhibit extends Service {
  static Config = z.object({
    enabled: z.boolean().default(false).volatile(),
  })

  private readonly agents = new Map<Agent, AgentActivity>()
  private backend: PowerInhibitBackend | undefined
  private unsupported = false
  private hold: Hold | undefined
  private failure: Error | undefined
  private retryBlocked = false
  private disposed = false
  private driving: Promise<void> | undefined
  private published: PowerInhibitState

  /**
   * @param ctx - Host context whose agent events drive the hold.
   * @param config - live setting.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'powerInhibit')
    this.published = this.state
    for (const agent of ctx.get('agents')?.list() ?? []) {
      if (agent.status === 'running') this.agents.set(agent, { running: true, pauses: new Set() })
    }
    ctx.on('agent/status', ({ agent, status }) => {
      const activity = this.activity(agent)
      activity.running = status === 'running'
      this.forgetIfQuiet(agent, activity)
      this.reconcile()
    }, { global: true })
    ctx.on('agent/paused', ({ agent, id }) => {
      this.activity(agent).pauses.add(id)
      this.reconcile()
    }, { global: true })
    ctx.on('agent/resumed', ({ agent, id }) => {
      const activity = this.agents.get(agent)
      if (activity === undefined) return
      activity.pauses.delete(id)
      this.forgetIfQuiet(agent, activity)
      this.reconcile()
    }, { global: true })
    ctx.on('agent/disposed', ({ agent }) => {
      this.agents.delete(agent)
      this.reconcile()
    }, { global: true })
    ctx.on('loader/volatile-update', () => { this.reconcile() })
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.effect(() => async () => {
      this.disposed = true
      this.reconcile()
      await this.driving
    }, 'power-inhibit: release the sleep hold')
  }

  /** What the sleep hold is doing now. */
  get state(): PowerInhibitState {
    if (!this.config.enabled.get()) return 'disabled'
    if (this.backend === undefined || this.unsupported) return 'unsupported'
    if (this.hold !== undefined) return 'active'
    return this.failure === undefined ? 'idle' : 'failed'
  }

  /**
   * Register the platform backend; only one may be registered at a time.
   * @param backend - mechanism that takes and releases holds.
   * @returns disposer that releases a hold the backend took and unregisters it; register it as an effect.
   * @throws PowerInhibitError with `POWER_INHIBIT_BACKEND_DUPLICATE` when another backend is registered.
   */
  registerBackend(backend: PowerInhibitBackend): () => Promise<void> {
    if (this.backend !== undefined) {
      throw new PowerInhibitError(
        `power-inhibit: backend "${backend.name}" cannot register while "${this.backend.name}" is registered`,
        'POWER_INHIBIT_BACKEND_DUPLICATE',
      )
    }
    this.backend = backend
    this.unsupported = false
    this.reconcile()
    return async () => {
      if (this.backend !== backend) return
      this.backend = undefined
      this.unsupported = false
      this.reconcile()
      await this.driving
    }
  }

  private activity(agent: Agent): AgentActivity {
    let activity = this.agents.get(agent)
    if (activity === undefined) {
      activity = { running: false, pauses: new Set() }
      this.agents.set(agent, activity)
    }
    return activity
  }

  private forgetIfQuiet(agent: Agent, activity: AgentActivity): void {
    if (!activity.running && activity.pauses.size === 0) this.agents.delete(agent)
  }

  /** Whether any agent runs and waits for no person. */
  private busy(): boolean {
    for (const activity of this.agents.values()) {
      if (activity.running && activity.pauses.size === 0) return true
    }
    return false
  }

  private nextStep(): Step | undefined {
    const enabled = !this.disposed && this.config.enabled.get()
    const busy = this.busy()
    if (!enabled) this.failure = undefined
    // A failed attempt waits for the next run instead of retrying within the same one.
    if (!enabled || !busy) this.retryBlocked = false
    const backend = this.backend
    const wanted = enabled && busy && backend !== undefined && !this.unsupported
    if (wanted && this.hold === undefined && !this.retryBlocked) return { kind: 'acquire', backend }
    if (!wanted && this.hold !== undefined) return { kind: 'release', hold: this.hold }
    return undefined
  }

  /** Start the serialized step loop unless it is already running; it reads the newest facts after every step. */
  private reconcile(): void {
    if (this.driving === undefined) {
      const step = this.nextStep()
      if (step !== undefined) this.driving = this.drive(step)
    }
    this.publish()
  }

  private async drive(first: Step): Promise<void> {
    try {
      for (let step: Step | undefined = first; step !== undefined; step = this.nextStep()) {
        if (step.kind === 'acquire') await this.acquire(step.backend)
        else await this.release(step.hold)
        this.publish()
      }
    } finally {
      this.driving = undefined
    }
  }

  private async acquire(backend: PowerInhibitBackend): Promise<void> {
    const hold: Hold = { lock: undefined, lost: false }
    try {
      hold.lock = await backend.acquire(POWER_INHIBIT_REASON, (cause) => { this.lose(hold, cause) })
    } catch (error) {
      // Routed on the code, so a backend built against another copy of this package is still understood.
      if (error instanceof HarnessError && error.code === 'POWER_INHIBIT_UNSUPPORTED') {
        this.unsupported = true
        this.ctx.logger.info('power-inhibit: %s cannot prevent sleep on this computer: %s', backend.name, error.message)
        return
      }
      this.fail(new PowerInhibitError(
        `power-inhibit: ${backend.name} could not prevent sleep; sessions keep running and the computer may sleep`,
        'POWER_INHIBIT_FAILED', { cause: error },
      ))
      return
    }
    // A hold reported lost before it was handed over is released here; `lose` already reported the failure.
    if (hold.lost) {
      await this.release(hold)
      return
    }
    this.hold = hold
    this.failure = undefined
  }

  private async release(hold: Hold): Promise<void> {
    this.hold = undefined
    try {
      await hold.lock?.release()
    } catch (error) {
      this.ctx.logger.warn('power-inhibit: releasing the sleep hold failed; the computer may stay awake until dsh exits', error)
    }
  }

  private lose(hold: Hold, cause: Error): void {
    if (hold.lost) return
    hold.lost = true
    // A hold already being released needs no report; a hold still being taken is reported now and released later.
    if (hold.lock !== undefined && this.hold !== hold) return
    this.hold = undefined
    this.fail(new PowerInhibitError(
      'power-inhibit: the sleep hold ended on its own; sessions keep running and the computer may sleep',
      'POWER_INHIBIT_LOST', { cause },
    ))
    this.reconcile()
  }

  private fail(error: PowerInhibitError): void {
    this.failure = error
    this.retryBlocked = true
    this.ctx.logger.warn(error.message, error.cause)
  }

  private publish(): void {
    const state = this.state
    if (this.disposed || state === this.published) return
    this.published = state
    this.ctx.emit('power-inhibit/state', state)
  }
}
