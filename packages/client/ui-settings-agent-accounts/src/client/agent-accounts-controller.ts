/** Sign-in status of the agent CLIs for the settings page: one list read and a re-check per CLI. */
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { AgentAccountEntry, AgentCliId } from '@deepseek-ai/dsh-agent-accounts/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** The `agentAccounts` Remote methods the page calls. */
export type AgentAccountsRemote = Pick<ClientRemote['agentAccounts'], 'list' | 'refresh'>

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
}

const INITIAL: AgentAccountsState = { phase: 'idle', accounts: [], refreshing: [], refreshFailed: [] }

/** Reads the registered CLIs and re-checks one at a time; answers from a replaced connection are dropped. */
export class AgentAccountsController {
  /** Observable page state. */
  readonly store: SnapshotStore<AgentAccountsState> = createSnapshotStore(INITIAL)
  private loading: Promise<void> | undefined
  private generation = 0

  constructor(private readonly remote: AgentAccountsRemote) {}

  private patch(patch: Partial<AgentAccountsState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /**
   * Read every CLI's status; concurrent calls share one read.
   * @returns Once the read settles; a failure lands in `phase` and keeps the accounts already shown.
   */
  load(): Promise<void> {
    if (this.loading !== undefined) return this.loading
    const loading = this.readList().finally(() => {
      if (this.loading === loading) this.loading = undefined
    })
    this.loading = loading
    return loading
  }

  private async readList(): Promise<void> {
    const generation = this.generation
    if (this.store.getSnapshot().phase !== 'ready') this.patch({ phase: 'loading' })
    const result = await this.remote.list()
    if (generation !== this.generation) return
    if (result.ok) this.patch({ phase: 'ready', accounts: result.value.accounts, refreshFailed: [] })
    else this.patch({ phase: 'failed' })
  }

  /**
   * Run one CLI's status command again, bypassing the Host's cached status.
   * @param id - the CLI to check.
   * @returns Once the check settles; a check already running for the CLI is not repeated.
   */
  async refresh(id: AgentCliId): Promise<void> {
    const before = this.store.getSnapshot()
    if (before.refreshing.includes(id)) return
    const generation = this.generation
    this.patch({ refreshing: [...before.refreshing, id], refreshFailed: before.refreshFailed.filter(other => other !== id) })
    const result = await this.remote.refresh(id)
    if (generation !== this.generation) return
    const state = this.store.getSnapshot()
    const refreshing = state.refreshing.filter(other => other !== id)
    if (result.ok) {
      this.patch({ refreshing, accounts: state.accounts.map(entry => entry.id === id ? result.value : entry) })
    } else {
      this.patch({ refreshing, refreshFailed: [...state.refreshFailed, id] })
    }
  }

  /**
   * Drop answers that belong to the previous connection and read again, unless the page has never read.
   * @returns Once the new read settles.
   */
  async reconnect(): Promise<void> {
    this.generation++
    this.loading = undefined
    if (this.store.getSnapshot().phase === 'idle') return
    this.patch({ refreshing: [] })
    await this.load()
  }

  /** Ignore every answer that arrives after the page's plugin unloads. */
  dispose(): void {
    this.generation++
  }
}
