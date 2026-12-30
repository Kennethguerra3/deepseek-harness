/**
 * Sign-in status and usage limits of the agent CLIs for the settings page: one list read, a re-check per CLI, and a
 * usage limit check per CLI whose usage command the user runs.
 */
import type { ClientRemote, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { AgentAccountEntry, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** The `agentAccounts` Remote methods the page calls. */
export type AgentAccountsRemote = Pick<ClientRemote['agentAccounts'], 'list' | 'refresh' | 'refreshQuota'>

/** Settings page state. */
export interface AgentAccountsState {
  /** `idle` before the first read, `failed` while the last list read did not reach the Host. */
  readonly phase: 'idle' | 'loading' | 'ready' | 'failed'
  /** Every registered CLI, in registration order. */
  readonly accounts: readonly AgentAccountEntry[]
  /** CLIs whose status is being checked again. */
  readonly refreshing: readonly AgentCliId[]
  /** CLIs whose last re-check did not reach the Host; each keeps its previous status. */
  readonly refreshFailed: readonly AgentCliId[]
  /** CLIs whose usage command is running. */
  readonly quotaRefreshing: readonly AgentCliId[]
  /** CLIs whose last usage limit check did not reach the Host; each keeps its previous limits. */
  readonly quotaRefreshFailed: readonly AgentCliId[]
}

const INITIAL: AgentAccountsState = {
  phase: 'idle', accounts: [], refreshing: [], refreshFailed: [], quotaRefreshing: [], quotaRefreshFailed: [],
}

/**
 * Call the Host and turn a call that throws, as one on a namespace that has gone away can, into no answer, so every
 * operation settles its own progress state.
 * @param call - starts the Remote call.
 * @returns The answer's value, or undefined when the Host refused the call or never answered it.
 */
export async function valueOf<T extends object>(call: () => Promise<RemoteResult<T>>): Promise<T | undefined> {
  try {
    const answer = await call()
    return answer.ok ? answer.value : undefined
  } catch (_noAnswer) {
    // The caller shows the same failed state and retry as for a refused call.
    return undefined
  }
}

/**
 * Reads the registered CLIs and re-checks one at a time; answers from a replaced connection, or from a list read a
 * later one superseded, are dropped.
 */
export class AgentAccountsController {
  /** Observable page state. */
  readonly store: SnapshotStore<AgentAccountsState> = createSnapshotStore(INITIAL)
  private loading: Promise<void> | undefined
  private generation = 0
  private reads = 0
  private disposed = false

  constructor(private readonly remote: AgentAccountsRemote) {}

  private patch(patch: Partial<AgentAccountsState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /**
   * Read every CLI's status; concurrent calls share one read.
   * @returns Once the read settles; a failure lands in `phase` and keeps the accounts already shown.
   */
  load(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.loading !== undefined) return this.loading
    const loading = this.readList().finally(() => {
      if (this.loading === loading) this.loading = undefined
    })
    this.loading = loading
    return loading
  }

  /**
   * Read every CLI's status again, superseding a read already running: its answer may predate a plugin that has
   * since registered or withdrawn a CLI.
   * @returns Once the new read settles.
   */
  reload(): Promise<void> {
    this.loading = undefined
    return this.load()
  }

  /** Read again after the Host's plugins changed, unless the page has never read. */
  changed(): void {
    if (this.store.getSnapshot().phase !== 'idle') void this.reload()
  }

  private async readList(): Promise<void> {
    const generation = this.generation
    const read = ++this.reads
    if (this.store.getSnapshot().phase !== 'ready') this.patch({ phase: 'loading' })
    const view = await valueOf(() => this.remote.list())
    if (generation !== this.generation || read !== this.reads) return
    if (view === undefined) this.patch({ phase: 'failed' })
    else this.patch({ phase: 'ready', accounts: view.accounts, refreshFailed: [], quotaRefreshFailed: [] })
  }

  /**
   * Run one CLI's status command again, bypassing the Host's cached status.
   * @param id - the CLI to check.
   * @returns Once the check settles; a check already running for the CLI is not repeated.
   */
  async refresh(id: AgentCliId): Promise<void> {
    const before = this.store.getSnapshot()
    if (this.disposed || before.refreshing.includes(id)) return
    const generation = this.generation
    this.patch({ refreshing: [...before.refreshing, id], refreshFailed: before.refreshFailed.filter(other => other !== id) })
    const checked = await valueOf(() => this.remote.refresh(id))
    if (generation !== this.generation) return
    const state = this.store.getSnapshot()
    const refreshing = state.refreshing.filter(other => other !== id)
    if (checked === undefined) this.patch({ refreshing, refreshFailed: [...state.refreshFailed, id] })
    else this.patch({ refreshing, accounts: state.accounts.map(entry => entry.id === id ? checked : entry) })
  }

  /**
   * Run the usage command that one CLI's entry shows the limits of. Only the user starts it; nothing repeats it.
   * @param id - the CLI whose limits to read.
   * @returns Once the check settles; a check already running for the CLI is not repeated.
   */
  async refreshQuota(id: AgentCliId): Promise<void> {
    const before = this.store.getSnapshot()
    if (this.disposed || before.quotaRefreshing.includes(id)) return
    const generation = this.generation
    this.patch({
      quotaRefreshing: [...before.quotaRefreshing, id],
      quotaRefreshFailed: before.quotaRefreshFailed.filter(other => other !== id),
    })
    const checked = await valueOf(() => this.remote.refreshQuota(id))
    if (generation !== this.generation) return
    const state = this.store.getSnapshot()
    const quotaRefreshing = state.quotaRefreshing.filter(other => other !== id)
    if (checked === undefined) this.patch({ quotaRefreshing, quotaRefreshFailed: [...state.quotaRefreshFailed, id] })
    else this.patch({ quotaRefreshing, accounts: state.accounts.map(entry => entry.id === id ? checked : entry) })
  }

  /**
   * Drop answers that belong to the previous connection and read again, unless the page has never read.
   * @returns Once the new read settles.
   */
  async reconnect(): Promise<void> {
    this.generation++
    this.loading = undefined
    if (this.store.getSnapshot().phase === 'idle') return
    this.patch({ refreshing: [], quotaRefreshing: [] })
    await this.load()
  }

  /** Ignore every answer that arrives after the page's plugin unloads, and call the Host no more. */
  dispose(): void {
    this.disposed = true
    this.generation++
  }
}
