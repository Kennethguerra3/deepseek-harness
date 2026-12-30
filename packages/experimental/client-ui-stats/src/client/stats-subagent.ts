/**
 * Out-of-process subagent runs as the parent's log records them: the child's catalog entry and the settlement notice
 * each run leaves. Both are durable records another plugin writes, so every field is read structurally and checked.
 * The Session's catalog projection then names each child and tells whether it ran out of process.
 */

import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SubagentCatalogEntry } from '@deepseek-ai/dsh-subagent/client'
import type { StatsAgentRow, StatsAgentUsage, StatsSubagentRuns, StatsSubagentState } from './stats-contract.ts'
import { addCount } from './stats-usage.ts'

/** What one parent event records about a child. */
export type SubagentFact =
  | {
    readonly kind: 'catalog'
    readonly childId: string
    readonly name: string | null
    /** Whether the entry records an out-of-process execution; null for a mode this view does not know. */
    readonly external: boolean | null
  }
  | {
    readonly kind: 'settled'
    readonly childId: string
    readonly inputTokens: number | null
    readonly outputTokens: number | null
  }

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

/**
 * Whether a catalog mode means the child ran out of process. The window's catalog events and the Session's catalog
 * projection both go through this one reading.
 * @param mode - the mode a catalog entry records.
 * @returns true for `external`, false for the in-process `continuable` and `one-shot` modes, and null for any other
 * value, `unknown` included.
 */
export function catalogModeExternal(mode: unknown): boolean | null {
  if (mode === 'external') return true
  if (mode === 'continuable' || mode === 'one-shot') return false
  return null
}

/**
 * Read the child fact one event records.
 * @param event - one durable or client-only Session event.
 * @returns the catalog entry or settlement notice of a child, or null for any other event and for a malformed record.
 */
export function subagentFact(event: SessionEventLike): SubagentFact | null {
  // The catalog event type belongs to the subagent plugin, which this client package does not load.
  const type: string = event.type
  if (type === 'subagent/catalog') {
    const data = record(event.data)
    const childId = text(data.childId)
    if (childId === null) return null
    return { kind: 'catalog', childId, name: text(data.name), external: catalogModeExternal(data.mode) }
  }
  if (event.type !== 'user/message') return null
  const source = record(event.data.source)
  const childId = text(source.senderSessionId)
  if (source.kind !== 'subagent-settled' || childId === null) return null
  // The notice's summary is English runtime prose, so no name is read from it; the catalog entry names the child.
  const usage = record(source.usage)
  return {
    kind: 'settled',
    childId,
    inputTokens: tokenCount(usage.inputTokens),
    outputTokens: tokenCount(usage.outputTokens),
  }
}

/**
 * State of a child before any of its facts.
 * @param childId - the child's Session id.
 * @returns the empty state.
 */
export function newSubagentState(childId: string): StatsSubagentState {
  return {
    childId,
    catalogName: null,
    external: null,
    runs: 0,
    inputRuns: 0,
    outputRuns: 0,
    inputTokens: null,
    outputTokens: null,
  }
}

/**
 * Fold one fact into the child's state.
 * @param state - the child's state so far.
 * @param fact - a fact about the same child.
 * @returns the next state.
 */
export function applySubagentFact(state: StatsSubagentState, fact: SubagentFact): StatsSubagentState {
  if (fact.kind === 'catalog') return { ...state, catalogName: fact.name, external: fact.external }
  return {
    ...state,
    runs: state.runs + 1,
    inputRuns: fact.inputTokens === null ? state.inputRuns : state.inputRuns + 1,
    outputRuns: fact.outputTokens === null ? state.outputRuns : state.outputRuns + 1,
    inputTokens: addCount(state.inputTokens, fact.inputTokens),
    outputTokens: addCount(state.outputTokens, fact.outputTokens),
  }
}

/**
 * The runs one child contributes to the By agent grouping. Whether the child ran out of process is decided later,
 * with the Session's catalog, because the window may not hold the child's catalog entry.
 * @param state - the child's folded state.
 * @returns its runs, or null before any settles.
 */
export function subagentRuns(state: StatsSubagentState): StatsSubagentRuns | null {
  if (state.runs === 0) return null
  return {
    childId: state.childId,
    name: state.catalogName,
    external: state.external,
    runs: state.runs,
    inputRuns: state.inputRuns,
    outputRuns: state.outputRuns,
    inputTokens: state.inputTokens,
    outputTokens: state.outputTokens,
  }
}

/** The agent name of a Session catalog entry, as the subagent list's `entryName` reads it; null when it has none. */
function entryName(entry: SubagentCatalogEntry): string | null {
  return entry.mode === 'continuable' || entry.mode === 'external' ? text(entry.name) : null
}

/**
 * Resolve the window's rows for display. A subagent's name and mode come from the Session's catalog projection,
 * which covers entries outside the window; the window's own catalog entry and then the child's Session id are the
 * fallbacks, so a child without an agent name shows its Session id, as the subagent list does. An out-of-process
 * child is always listed, so one whose CLI reported nothing still shows, and a child run in process never is, since
 * it keeps its usage in its own Session. A child whose mode neither source records is listed once it reports usage,
 * because only an out-of-process child reports it.
 * @param agents - the snapshot's rows.
 * @param catalog - the Session's `subagentCatalog` projection, undefined when the host does not provide it.
 * @returns the rows to show, in snapshot order.
 */
export function resolveAgentRows(
  agents: readonly StatsAgentUsage[], catalog: readonly SubagentCatalogEntry[] | undefined,
): StatsAgentRow[] {
  const entries = new Map<string, SubagentCatalogEntry>((catalog ?? []).map(entry => [entry.id, entry]))
  return agents.flatMap((agent): StatsAgentRow[] => {
    const counts = {
      key: agent.key,
      requests: agent.requests,
      inputReported: agent.inputReported,
      outputReported: agent.outputReported,
      inputTokens: agent.inputTokens,
      outputTokens: agent.outputTokens,
    }
    if (agent.kind === 'route') return [{ ...counts, kind: 'route', name: agent.model, provider: agent.provider }]
    const entry = entries.get(agent.childId)
    const external = entry === undefined ? agent.external : catalogModeExternal(entry.mode)
    // A child run in process keeps its usage in its own Session; one whose mode is unknown shows once it reports.
    if (external === false) return []
    if (external === null && agent.inputReported === 0 && agent.outputReported === 0) return []
    const name = (entry === undefined ? null : entryName(entry)) ?? agent.name ?? agent.childId
    return [{ ...counts, kind: 'subagent', name, provider: null }]
  })
}
