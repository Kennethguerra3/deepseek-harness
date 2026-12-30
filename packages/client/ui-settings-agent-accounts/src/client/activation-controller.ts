/**
 * The switches that turn the uses of agent CLIs on: whether the profile runs each use's bundle and, for a bundle that
 * ships the CLI's row off, that row, read and switched through the Host plugin manager with the calls the Plugins page
 * makes.
 */
import type { AgentCliActivation, AgentCliId, ClaudeCodeRouteAccountId } from '@deepseek-ai/dsh-agent-accounts/types'
import type { BundleInfo, ChangeResult, ClientRemote, PluginEntryId, PluginInfo } from '@deepseek-ai/dsh-api-remotes/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { valueOf } from './agent-accounts-controller.ts'

/**
 * Package name of the bundle that carries the Claude Code model route. Spelled here rather than imported: a client
 * package must not depend on a Host package.
 */
export const CLAUDE_CODE_ROUTE_BUNDLE = '@deepseek-ai/dsh-llm-claude-code'

/**
 * Package name of the bundle that carries the Codex model route, which answers inside Codex's read-only sandbox. Spelled
 * here for the same reason as {@link CLAUDE_CODE_ROUTE_BUNDLE}.
 */
export const CODEX_ROUTE_BUNDLE = '@deepseek-ai/dsh-llm-codex'

/** The id the route registers its CLI under in `agentAccounts`; a Claude Code subagent registers under another one. */
export const CLAUDE_CODE_ROUTE_ID: AgentCliId = brandString<AgentCliId>('llm-claude-code' satisfies ClaudeCodeRouteAccountId)

/** The Claude Code model route as a use; its switch exists even while no catalog entry lists Claude Code. */
export const CLAUDE_CODE_ROUTE: AgentCliActivation = { bundle: CLAUDE_CODE_ROUTE_BUNDLE, role: 'route', onDemand: false }

/** What one switch turns on: a bundle and, when the bundle ships the CLI's row off, that row. */
export type ActivationTarget = Pick<AgentCliActivation, 'bundle' | 'row'>

/** The `pluginManager` Remote methods the switches call. */
export type ActivationPluginManager =
  Pick<ClientRemote['pluginManager'], 'listBundles' | 'listPlugins' | 'setBundleEnabled' | 'setPluginEnabled'>

/**
 * What the last switch left to say: it did not apply; it applies at the next start; the bundle applies at the next
 * start and its row can be turned on only after it, so the switch is needed again; or a higher layer overrides it.
 */
export type SwitchOutcome = 'failed' | 'restart' | 'restart-then-switch' | 'overridden'

/** One use as the profile holds it. */
export interface ActivationView {
  /** False for an on-demand bundle the installation does not hold yet, which the Plugins page downloads and installs. */
  readonly installed: boolean
  /** The bundle is selected and, for a use with a row, that row runs. */
  readonly enabled: boolean
  /** The plugin manager cannot switch the bundle or its row from here. */
  readonly locked: boolean
}

/** The switches' state. */
export interface ActivationsState {
  /**
   * `unavailable` while no plugin manager answers the current Peer, `idle` before the first read, `failed` while the
   * last read did not reach the Host.
   */
  readonly phase: 'unavailable' | 'idle' | 'loading' | 'ready' | 'failed'
  /**
   * Each use the last successful read covered, by {@link activationKey}; null when the installation neither ships nor
   * offers the use's bundle. A use the reads have not covered yet is absent.
   */
  readonly views: Readonly<Record<string, ActivationView | null>>
  /** The key of the use being switched or read back; another switch waits until it ends. */
  readonly switching: string | null
  /** What the latest switch left to say, with the key of its use; null once another switch starts. */
  readonly outcome: { readonly key: string; readonly outcome: SwitchOutcome } | null
}

type Application = ChangeResult['application']

/** The bundles a read found, and the Loader entries when one of their rows has an entry. */
interface Listing {
  readonly bundles: readonly BundleInfo[]
  readonly plugins: readonly PluginInfo[]
}

const UNAVAILABLE: ActivationsState = { phase: 'unavailable', views: {}, switching: null, outcome: null }

/**
 * Name one use in {@link ActivationsState}.
 * @param target - the use.
 * @returns the bundle's package name, followed by `#` and the row id when the use has a row.
 */
export function activationKey(target: ActivationTarget): string {
  return target.row === undefined ? target.bundle : `${target.bundle}#${target.row}`
}

function entryOf(bundle: BundleInfo, row: string): PluginEntryId | undefined {
  return bundle.rows.find(candidate => candidate.rowId === row)?.entryId
}

function viewOf({ bundle: name, row }: ActivationTarget, { bundles, plugins }: Listing): ActivationView | null {
  const bundle = bundles.find(entry => entry.name === name)
  if (bundle === undefined) return null
  // An on-demand catalog entry offers what to install; any other missing bundle is not one this installation offers.
  if (bundle.availability === 'missing') {
    return bundle.installTarget === undefined ? null : { installed: false, enabled: false, locked: false }
  }
  const locked = bundle.readOnlyReason !== undefined
  if (row === undefined) return { installed: true, enabled: bundle.enabled, locked }
  const entryId = entryOf(bundle, row)
  const plugin = entryId === undefined ? undefined : plugins.find(entry => entry.entryId === entryId)
  return {
    installed: true,
    enabled: bundle.enabled && plugin?.enabled === true,
    locked: locked || plugin?.readOnlyReason !== undefined,
  }
}

function switchOutcome(application: Application): SwitchOutcome | null {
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

function applicationOf(change: ChangeResult | undefined): Application {
  return change?.application ?? 'failed'
}

/**
 * Reads and switches the uses it tracks while a plugin manager is attached; answers from a detached manager, a replaced
 * connection, or a read a later one superseded are dropped. One read covers every tracked use.
 */
export class ActivationsController {
  /** Observable switch state. */
  readonly store: SnapshotStore<ActivationsState> = createSnapshotStore(UNAVAILABLE)
  private remote: ActivationPluginManager | undefined
  private readonly targets = new Map<string, ActivationTarget>()
  private generation = 0
  private reads = 0
  /** The latest read; a read it superseded settles with it. */
  private reading: Promise<void> = Promise.resolve()

  /** @param targets - the uses to read from the first read on. */
  constructor(targets: readonly ActivationTarget[]) {
    this.track(targets)
  }

  /**
   * Start answering through a plugin manager the current Peer may switch bundles with.
   * @param remote - the Host's `pluginManager` Remote.
   * @returns Detaches it again: the switches read `unavailable` and drop answers still in flight.
   */
  attach(remote: ActivationPluginManager): () => void {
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

  /**
   * Read the given uses from now on too; a use it already tracks is kept once. Adding a use reads again, once a read
   * has run.
   * @param targets - the uses, such as those the catalog names for each listed product.
   */
  track(targets: readonly ActivationTarget[]): void {
    let added = false
    for (const { bundle, row } of targets) {
      // Only the bundle and the row: an activation also carries its role and whether Plugins downloads it.
      const target: ActivationTarget = row === undefined ? { bundle } : { bundle, row }
      const key = activationKey(target)
      if (this.targets.has(key)) continue
      this.targets.set(key, target)
      added = true
    }
    if (added) this.changed()
  }

  /** Read the uses unless a read already ran since the manager attached. */
  ensure(): void {
    if (this.store.getSnapshot().phase === 'idle') void this.load()
  }

  /** Read again after the profile's plugins changed or the connection was replaced, once a read has run. */
  changed(): void {
    const { phase } = this.store.getSnapshot()
    if (phase !== 'idle' && phase !== 'unavailable') void this.load()
  }

  /**
   * Read whether the profile runs each tracked use.
   * @returns Once the read settles, or the later one that superseded it; a failure lands in `phase` and keeps the
   *   uses already shown.
   */
  load(): Promise<void> {
    if (this.remote === undefined) return Promise.resolve()
    const read = ++this.reads
    const reading = this.read(this.remote, read)
    // Publishing `loading` runs subscribers, and one that starts a later read has already set `reading`.
    if (read === this.reads) this.reading = reading
    return reading
  }

  private async read(remote: ActivationPluginManager, read: number): Promise<void> {
    const generation = this.generation
    const targets = [...this.targets.values()]
    if (this.store.getSnapshot().phase !== 'ready') this.patch({ phase: 'loading' })
    const listing = await this.list(remote, targets)
    if (generation !== this.generation) return
    if (read !== this.reads) {
      await this.reading
      return
    }
    if (listing === undefined) {
      this.patch({ phase: 'failed' })
      return
    }
    this.patch({ phase: 'ready', views: Object.fromEntries(targets.map(target => [activationKey(target), viewOf(target, listing)])) })
  }

  /** The bundles the uses name and, when one of their rows has an entry, the Loader entries; undefined when a call fails. */
  private async list(remote: ActivationPluginManager, targets: readonly ActivationTarget[]): Promise<Listing | undefined> {
    const names = [...new Set(targets.map(target => target.bundle))]
    const bundles = await valueOf(() => remote.listBundles({ names }))
    if (bundles === undefined) return undefined
    const rowsRun = targets.some(({ bundle, row }) => {
      const info = bundles.find(entry => entry.name === bundle)
      return row !== undefined && info !== undefined && entryOf(info, row) !== undefined
    })
    if (!rowsRun) return { bundles, plugins: [] }
    const plugins = await valueOf(() => remote.listPlugins())
    return plugins === undefined ? undefined : { bundles, plugins }
  }

  /**
   * Switch one use on or off, then read every use back; nothing starts while another switch runs. A use with a row is
   * turned on by selecting its bundle when the profile does not, and then enabling the row; it is turned off by
   * disabling only the row, because other CLIs may run from the same bundle.
   * @param target - the use.
   * @param enabled - whether the profile should run it.
   * @returns Once the switch and the latest read after it settle, so `switching` ends with the uses that read found.
   */
  async setEnabled(target: ActivationTarget, enabled: boolean): Promise<void> {
    const remote = this.remote
    if (remote === undefined || this.store.getSnapshot().switching !== null) return
    const generation = this.generation
    const key = activationKey(target)
    this.patch({ switching: key, outcome: null })
    const outcome = target.row === undefined
      ? switchOutcome(applicationOf(await valueOf(() => remote.setBundleEnabled(target.bundle, enabled))))
      : await this.switchRow(remote, target.bundle, target.row, enabled, generation)
    if (generation !== this.generation) return
    await this.load()
    if (generation !== this.generation) return
    this.patch({ switching: null, outcome: outcome === null ? null : { key, outcome } })
  }

  private async bundleOf(remote: ActivationPluginManager, name: string): Promise<BundleInfo | undefined> {
    return (await valueOf(() => remote.listBundles({ names: [name] })))?.find(entry => entry.name === name)
  }

  /** Each step starts only while `generation` is current, so a detached or unloaded switch calls the Host no more. */
  private async switchRow(
    remote: ActivationPluginManager, bundle: string, row: string, enabled: boolean, generation: number,
  ): Promise<SwitchOutcome | null> {
    const before = await this.bundleOf(remote, bundle)
    if (generation !== this.generation) return null
    if (before === undefined) return 'failed'
    let entryId = entryOf(before, row)
    if (enabled && !before.enabled) {
      const application = applicationOf(await valueOf(() => remote.setBundleEnabled(bundle, true)))
      if (generation !== this.generation) return null
      // The row gets its entry only once the bundle runs; after a restart the row is still off.
      if (application === 'restart-required') return 'restart-then-switch'
      if (application !== 'applied') return switchOutcome(application)
      const after = await this.bundleOf(remote, bundle)
      if (generation !== this.generation) return null
      entryId = after === undefined ? undefined : entryOf(after, row)
      if (entryId === undefined) return 'failed'
    } else if (entryId === undefined) {
      // A row without an entry does not run. A selected bundle without entries waits for a restart, or failed to load.
      if (!enabled) return null
      return before.error === undefined ? 'restart-then-switch' : 'failed'
    }
    const rowEntry = entryId
    return switchOutcome(applicationOf(await valueOf(() => remote.setPluginEnabled(rowEntry, enabled))))
  }

  /** Ignore every answer that arrives after the plugin unloads. */
  dispose(): void {
    this.generation++
    this.remote = undefined
  }

  private patch(change: Partial<ActivationsState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...change })
  }
}
