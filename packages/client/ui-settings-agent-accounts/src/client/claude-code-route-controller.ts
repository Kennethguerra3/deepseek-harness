/**
 * The Claude Code model route's switch: whether the profile runs the bundle that carries it, read and switched through
 * the Host plugin manager, the same calls the Plugins page makes.
 */
import type { AgentCliId, ClaudeCodeRouteAccountId } from '@deepseek-ai/dsh-agent-accounts/types'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { valueOf } from './agent-accounts-controller.ts'

/**
 * Package name of the bundle that carries the Claude Code model route. Spelled here rather than imported: a client
 * package must not depend on a Host package.
 */
export const CLAUDE_CODE_ROUTE_BUNDLE = '@deepseek-ai/dsh-llm-claude-code'

/** The id the route registers its CLI under in `agentAccounts`; a Claude Code subagent registers under another one. */
export const CLAUDE_CODE_ROUTE_ID: AgentCliId = brandString<AgentCliId>('llm-claude-code' satisfies ClaudeCodeRouteAccountId)

/** The `pluginManager` Remote methods the switch calls. */
export type RoutePluginManager = Pick<ClientRemote['pluginManager'], 'listBundles' | 'setBundleEnabled'>

/** What the last switch left to say: it did not apply, it applies at the next start, or a higher layer overrides it. */
export type RouteSwitchOutcome = 'failed' | 'restart' | 'overridden'

/** The route bundle as the profile holds it. */
export interface RouteBundle {
  /** Selected in the profile. */
  readonly enabled: boolean
  /** The plugin manager cannot switch it from here. */
  readonly locked: boolean
}

/** The switch's state. */
export interface ClaudeCodeRouteState {
  /**
   * `unavailable` while no plugin manager answers the current Peer, `idle` before the first read, `failed` while the
   * last read did not reach the Host.
   */
  readonly phase: 'unavailable' | 'idle' | 'loading' | 'ready' | 'failed'
  /** The bundle once a read succeeded; null when this installation does not ship it. */
  readonly bundle: RouteBundle | null
  /** A switch is being written or read back. */
  readonly switching: boolean
  /** What the latest switch left to say; null once another switch starts. */
  readonly outcome: RouteSwitchOutcome | null
}

const UNAVAILABLE: ClaudeCodeRouteState = { phase: 'unavailable', bundle: null, switching: false, outcome: null }

/**
 * Reads and switches the route's bundle while a plugin manager is attached; answers from a detached manager, a
 * replaced connection, or a read a later one superseded are dropped.
 */
export class ClaudeCodeRouteController {
  /** Observable switch state. */
  readonly store: SnapshotStore<ClaudeCodeRouteState> = createSnapshotStore(UNAVAILABLE)
  private remote: RoutePluginManager | undefined
  private generation = 0
  private reads = 0
  /** The latest read; a read it superseded settles with it. */
  private reading: Promise<void> = Promise.resolve()

  /**
   * Start answering through a plugin manager the current Peer may switch bundles with.
   * @param remote - the Host's `pluginManager` Remote.
   * @returns Detaches it again: the switch reads `unavailable` and drops answers still in flight.
   */
  attach(remote: RoutePluginManager): () => void {
    this.generation++
    this.remote = remote
    this.store.set({ ...UNAVAILABLE, phase: 'idle' })
    return () => {
      if (this.remote !== remote) return
      this.generation++
      this.remote = undefined
      this.store.set(UNAVAILABLE)
    }
  }

  /** Read the bundle unless a read already ran since the manager attached. */
  ensure(): void {
    if (this.store.getSnapshot().phase === 'idle') void this.load()
  }

  /** Read again after the profile's bundles changed or the connection was replaced, once a read has run. */
  changed(): void {
    const { phase } = this.store.getSnapshot()
    if (phase !== 'idle' && phase !== 'unavailable') void this.load()
  }

  /**
   * Read whether the profile runs the route's bundle.
   * @returns Once the read settles, or the later one that superseded it; a failure lands in `phase` and keeps the bundle
   *   already shown.
   */
  load(): Promise<void> {
    if (this.remote === undefined) return Promise.resolve()
    const read = ++this.reads
    const reading = this.read(this.remote, read)
    // Publishing `loading` runs subscribers, and one that starts a later read has already set `reading`.
    if (read === this.reads) this.reading = reading
    return reading
  }

  private async read(remote: RoutePluginManager, read: number): Promise<void> {
    const generation = this.generation
    if (this.store.getSnapshot().phase !== 'ready') this.patch({ phase: 'loading' })
    const bundles = await valueOf(() => remote.listBundles({ names: [CLAUDE_CODE_ROUTE_BUNDLE] }))
    if (generation !== this.generation) return
    if (read !== this.reads) {
      await this.reading
      return
    }
    if (bundles === undefined) {
      this.patch({ phase: 'failed' })
      return
    }
    const bundle = bundles.find(entry => entry.name === CLAUDE_CODE_ROUTE_BUNDLE)
    this.patch({
      phase: 'ready',
      bundle: bundle === undefined || bundle.availability === 'missing'
        ? null
        : { enabled: bundle.enabled, locked: bundle.readOnlyReason !== undefined },
    })
  }

  /**
   * Switch the route's bundle on or off, then read it back; a switch already running is not repeated.
   * @param enabled - whether the profile should run the route.
   * @returns Once the switch and the latest read after it settle, so `switching` ends with the bundle that read found.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    const remote = this.remote
    if (remote === undefined || this.store.getSnapshot().switching) return
    const generation = this.generation
    this.patch({ switching: true, outcome: null })
    const change = await valueOf(() => remote.setBundleEnabled(CLAUDE_CODE_ROUTE_BUNDLE, enabled))
    if (generation !== this.generation) return
    const outcome = switchOutcome(change?.application ?? 'failed')
    await this.load()
    if (generation !== this.generation) return
    this.patch({ switching: false, outcome })
  }

  /** Ignore every answer that arrives after the plugin unloads. */
  dispose(): void {
    this.generation++
    this.remote = undefined
  }

  private patch(change: Partial<ClaudeCodeRouteState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...change })
  }
}

function switchOutcome(application: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled'): RouteSwitchOutcome | null {
  switch (application) {
    case 'failed':
      return 'failed'
    case 'restart-required':
      return 'restart'
    case 'overridden':
      return 'overridden'
    case 'applied':
    case 'cancelled':
      return null
  }
}
