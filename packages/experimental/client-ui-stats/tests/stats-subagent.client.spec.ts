import { describe, expect, it } from 'vitest'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { SubagentCatalogEntry } from '@deepseek-ai/dsh-subagent/client'
import { buildAgentUsage, buildTurns } from '../src/client/stats-aggregate.ts'
import type {
  StatsAgentUsage, StatsCompactionMetrics, StatsStepMetrics, StatsSubagentRuns, StatsSubagentUsage, StatsTurnMetrics,
  StatsViewNode,
} from '../src/client/stats-contract.ts'
import {
  applySubagentFact, catalogModeExternal, newSubagentState, resolveAgentRows, subagentFact, subagentRuns,
} from '../src/client/stats-subagent.ts'

let seq = 0

/** One durable event; payloads are fixtures, so this is where the test stops type-checking them. */
function event(type: string, data: unknown): SessionEvent {
  seq += 1
  return { type, seq: SessionSeq(seq), time: 1_000 + seq, data } as SessionEvent
}

/** A parent catalog entry for one child. */
function catalog(childId: unknown, fields: Record<string, unknown> = {}): SessionEvent {
  return event('subagent/catalog', { version: 3, childId, childCreatedAt: 1, mode: 'external', name: 'reviewer', ...fields })
}

/** A settlement notice the parent receives when one of the child's runs ends. */
function settled(source: Record<string, unknown>): SessionEvent {
  return event('user/message', {
    role: 'user',
    id: `notice-${seq}`,
    content: [{ type: 'text', text: 'Background subagent reviewer finished.' }],
    source: {
      kind: 'subagent-settled',
      form: 'notice',
      summary: 'Background subagent reviewer finished. It cannot receive follow-up messages.',
      stopReason: 'completed',
      senderSessionId: 'child-1',
      ...source,
    },
  })
}

/** Fold the facts of the given events in log order. */
function fold(events: readonly SessionEvent[]): StatsSubagentRuns | null {
  let state = newSubagentState('child-1')
  for (const item of events) {
    const fact = subagentFact(item)
    if (fact !== null) state = applySubagentFact(state, fact)
  }
  return subagentRuns(state)
}

/** One settled step; defaults name no route and report no usage. */
function stepOf(overrides: Partial<StatsStepMetrics> = {}): StatsStepMetrics {
  return {
    turn: 1,
    step: 1,
    startTime: 1_000,
    endTime: 2_000,
    context: null,
    ttft: null,
    model: null,
    decode: null,
    tps: null,
    output: null,
    tool: null,
    toolWall: null,
    tools: [],
    calls: [],
    toolOutput: 0,
    retries: 0,
    toolErrors: 0,
    answer: null,
    answerBody: null,
    answerTruncated: false,
    cacheRead: null,
    cacheWrite: null,
    cacheHit: null,
    wall: 1_000,
    toolPending: 0,
    running: false,
    interrupted: false,
    aborted: false,
    ...overrides,
  }
}

/** One compaction row; defaults name no route. */
function compactionOf(overrides: Partial<StatsCompactionMetrics> = {}): StatsCompactionMetrics {
  return {
    compactionId: 'cmp-1',
    turn: 1,
    startTime: 1_500,
    endTime: 1_800,
    wall: 300,
    running: false,
    context: null,
    output: null,
    cacheHit: null,
    cacheRead: null,
    cacheWrite: null,
    provider: null,
    model: null,
    shadowedTokens: null,
    summaryChars: null,
    error: null,
    ...overrides,
  }
}

/** One turn holding the given steps and compactions. */
function turnOf(steps: readonly StatsStepMetrics[], compactions: readonly StatsCompactionMetrics[] = []): StatsTurnMetrics {
  return { ...buildTurns(steps.map(stepNode))[0]!, compactions }
}

function stepNode(metrics: StatsStepMetrics): StatsViewNode {
  return {
    key: `step:${metrics.turn}:${metrics.step}`,
    kind: 'stats-step',
    id: `${metrics.turn}:${metrics.step}`,
    target: 'stats',
    anchorSeq: metrics.step,
    location: { kind: 'unresolved' },
    data: { kind: 'step', metrics },
  }
}

function subagentNode(anchorSeq: number, runs: StatsSubagentRuns): StatsViewNode {
  return {
    key: `subagent:${runs.childId}`,
    kind: 'stats-subagent',
    id: `subagent:${runs.childId}`,
    target: 'stats',
    anchorSeq,
    location: { kind: 'unresolved' },
    data: { kind: 'subagent', runs },
  }
}

describe('subagent facts', () => {
  it('reads a catalog entry by its agent name, never its task label, and notes whether it runs out of process', () => {
    expect(subagentFact(catalog('child-1'))).toEqual({ kind: 'catalog', childId: 'child-1', name: 'reviewer', external: true })
    expect(subagentFact(catalog('child-2', { version: 2, name: undefined, label: 'review the diff' })))
      .toEqual({ kind: 'catalog', childId: 'child-2', name: null, external: true })
    expect(subagentFact(catalog('child-3', { mode: 'continuable', name: '', label: '' })))
      .toEqual({ kind: 'catalog', childId: 'child-3', name: null, external: false })
    expect(subagentFact(catalog('child-4', { version: 1, mode: 'unknown', name: undefined })))
      .toEqual({ kind: 'catalog', childId: 'child-4', name: null, external: null })
  })

  it('reads a catalog mode as out of process, in process, or not known', () => {
    expect(catalogModeExternal('external')).toBe(true)
    expect(catalogModeExternal('continuable')).toBe(false)
    expect(catalogModeExternal('one-shot')).toBe(false)
    expect(catalogModeExternal('unknown')).toBeNull()
    expect(catalogModeExternal('remote')).toBeNull()
    expect(catalogModeExternal(undefined)).toBeNull()
  })

  it('reads the counts of a settlement notice, keeping only the counts it can trust, and no name from its prose', () => {
    expect(subagentFact(settled({ usage: { inputTokens: 1_200, outputTokens: 150 } }))).toEqual({
      kind: 'settled', childId: 'child-1', inputTokens: 1_200, outputTokens: 150,
    })
    expect(subagentFact(settled({ usage: { inputTokens: -1, outputTokens: 1.5 }, summary: 'notice' }))).toEqual({
      kind: 'settled', childId: 'child-1', inputTokens: null, outputTokens: null,
    })
    expect(subagentFact(settled({ usage: 'none', summary: undefined }))).toMatchObject({ inputTokens: null, outputTokens: null })
  })

  it('reads nothing from another event or a record it cannot attribute', () => {
    expect(subagentFact(catalog(7))).toBeNull()
    expect(subagentFact(catalog(null))).toBeNull()
    expect(subagentFact(event('subagent/catalog', 'not a record'))).toBeNull()
    expect(subagentFact(settled({ senderSessionId: '' }))).toBeNull()
    expect(subagentFact(settled({ kind: 'agent-message' }))).toBeNull()
    expect(subagentFact(event('user/message', { role: 'user', id: 'u', content: [], source: { kind: 'user' } }))).toBeNull()
    expect(subagentFact(event('step/start', { turn: 1, step: 1 }))).toBeNull()
  })
})

describe('subagent runs', () => {
  it('sums the counts each run reported, counts apart the runs that reported each, and keeps an unreported count null', () => {
    const runs = fold([
      catalog('child-1'),
      settled({ usage: { inputTokens: 900, outputTokens: 100 } }),
      settled({ usage: { inputTokens: 300 } }),
      settled({}),
    ])
    expect(runs).toEqual({
      childId: 'child-1',
      name: 'reviewer',
      external: true,
      runs: 3,
      inputRuns: 2,
      outputRuns: 1,
      inputTokens: 1_200,
      outputTokens: 100,
    })
  })

  it('lists an out-of-process child whose CLI reported nothing with both counts null, never zero', () => {
    expect(fold([catalog('child-1'), settled({})])).toEqual({
      childId: 'child-1',
      name: 'reviewer',
      external: true,
      runs: 1,
      inputRuns: 0,
      outputRuns: 0,
      inputTokens: null,
      outputTokens: null,
    })
  })

  it('leaves the name and mode open when the window does not hold the catalog entry, whatever the notice prose says', () => {
    expect(fold([settled({ usage: { outputTokens: 5 } })])).toEqual({
      childId: 'child-1',
      name: null,
      external: null,
      runs: 1,
      inputRuns: 0,
      outputRuns: 1,
      inputTokens: null,
      outputTokens: 5,
    })
  })

  it('records a child run in process, so the view can leave it out', () => {
    expect(fold([catalog('child-1', { mode: 'continuable', label: 'task', name: 'drafter' }), settled({})]))
      .toMatchObject({ childId: 'child-1', name: 'drafter', external: false, runs: 1 })
  })

  it('leaves out a child before its first run settles', () => {
    expect(fold([catalog('child-1')])).toBeNull()
    expect(fold([])).toBeNull()
  })
})

/** The runs of one child as the window folded them. */
function runsOf(overrides: Partial<StatsSubagentRuns> = {}): StatsSubagentRuns {
  return {
    childId: 'child-1',
    name: 'reviewer',
    external: true,
    runs: 1,
    inputRuns: 0,
    outputRuns: 0,
    inputTokens: null,
    outputTokens: null,
    ...overrides,
  }
}

describe('by agent grouping', () => {
  it('groups requests by provider and model, counts apart the ones that reported each count, then lists subagents', () => {
    const turn = turnOf([
      stepOf({ step: 1, route: { provider: 'deepseek', model: 'deepseek-v4' }, context: 1_000, output: 200 }),
      stepOf({ step: 2, route: { provider: 'openai-codex', model: 'gpt-5.5' } }),
      stepOf({ step: 3, route: { provider: 'deepseek', model: 'deepseek-v4' }, context: 1_500, output: null }),
      stepOf({ step: 6, route: { provider: 'deepseek', model: 'deepseek-v4' } }),
      // A step that settled no message names no route and is not a request.
      stepOf({ step: 4, route: null, context: 9 }),
      stepOf({ step: 5, context: 9 }),
    ], [
      compactionOf({ provider: 'deepseek', model: 'deepseek-v4', context: 500, output: 50 }),
      compactionOf({ compactionId: 'cmp-2', running: true }),
    ])
    const silent = runsOf({ childId: 'child-2', name: null, external: null })
    const reporting = runsOf({ runs: 2, inputRuns: 2, outputRuns: 1, inputTokens: 32_404, outputTokens: 387 })
    const agents = buildAgentUsage([turn], [subagentNode(40, silent), stepNode(stepOf()), subagentNode(30, reporting)])
    expect(agents).toEqual([
      {
        key: 'route:["deepseek","deepseek-v4"]',
        kind: 'route',
        provider: 'deepseek',
        model: 'deepseek-v4',
        requests: 4,
        inputReported: 3,
        outputReported: 2,
        inputTokens: 3_000,
        outputTokens: 250,
      },
      {
        key: 'route:["openai-codex","gpt-5.5"]',
        kind: 'route',
        provider: 'openai-codex',
        model: 'gpt-5.5',
        requests: 1,
        inputReported: 0,
        outputReported: 0,
        inputTokens: null,
        outputTokens: null,
      },
      {
        key: 'subagent:child-1',
        kind: 'subagent',
        childId: 'child-1',
        name: 'reviewer',
        external: true,
        requests: 2,
        inputReported: 2,
        outputReported: 1,
        inputTokens: 32_404,
        outputTokens: 387,
      },
      {
        key: 'subagent:child-2',
        kind: 'subagent',
        childId: 'child-2',
        name: null,
        external: null,
        requests: 1,
        inputReported: 0,
        outputReported: 0,
        inputTokens: null,
        outputTokens: null,
      },
    ])
  })

  it('keeps subagent contributions out of the turn rows', () => {
    expect(buildTurns([subagentNode(1, runsOf())])).toEqual([])
    expect(buildAgentUsage([], [])).toEqual([])
  })
})

/** One subagent row of the snapshot. */
function childUsage(childId: string, overrides: Partial<StatsSubagentUsage> = {}): StatsSubagentUsage {
  return {
    key: `subagent:${childId}`,
    kind: 'subagent',
    childId,
    name: null,
    external: null,
    requests: 1,
    inputReported: 0,
    outputReported: 0,
    inputTokens: null,
    outputTokens: null,
    ...overrides,
  }
}

/** The mode-specific fields of one catalog entry, one variant at a time. */
type EntryFields = SubagentCatalogEntry extends infer Entry
  ? Entry extends SubagentCatalogEntry ? Omit<Entry, 'id' | 'createdAt'> : never
  : never

/** One Session catalog entry. */
function entry(id: string, fields: EntryFields): SubagentCatalogEntry {
  return { id: SessionId(id), createdAt: 1, ...fields }
}

describe('agent rows', () => {
  const route: StatsAgentUsage = {
    key: 'route:["deepseek","deepseek-v4"]',
    kind: 'route',
    provider: 'deepseek',
    model: 'deepseek-v4',
    requests: 2,
    inputReported: 1,
    outputReported: 2,
    inputTokens: 1_000,
    outputTokens: 200,
  }

  it('names a route by its model and a subagent by the agent name the subagent list reads, from the Session catalog', () => {
    const rows = resolveAgentRows([
      route,
      childUsage('child-1', { name: 'stale window name', inputReported: 1, inputTokens: 40 }),
      childUsage('child-2'),
      childUsage('child-3', { outputReported: 1, outputTokens: 7 }),
      childUsage('child-4', { outputReported: 1, outputTokens: 9 }),
      childUsage('child-5'),
    ], [
      entry('child-1', { mode: 'external', name: 'reviewer', label: 'review the diff' }),
      entry('child-2', { mode: 'external', label: 'summarize the log' }),
      entry('child-3', { mode: 'one-shot', label: 'one task' }),
      entry('child-4', { mode: 'unknown' }),
      entry('child-5', { mode: 'unknown', label: 'silent' }),
    ])
    const counts = { requests: 1, inputReported: 0, outputReported: 0, inputTokens: null, outputTokens: null }
    expect(rows).toEqual([
      {
        key: route.key, kind: 'route', name: 'deepseek-v4', provider: 'deepseek',
        requests: 2, inputReported: 1, outputReported: 2, inputTokens: 1_000, outputTokens: 200,
      },
      { ...counts, key: 'subagent:child-1', kind: 'subagent', name: 'reviewer', provider: null, inputReported: 1, inputTokens: 40 },
      // Without an agent name the Session id stands in, never the task label.
      { ...counts, key: 'subagent:child-2', kind: 'subagent', name: 'child-2', provider: null },
      // The one-shot child ran in process and is left out; an entry of unknown mode shows once it reports.
      { ...counts, key: 'subagent:child-4', kind: 'subagent', name: 'child-4', provider: null, outputReported: 1, outputTokens: 9 },
    ])
  })

  it('keeps an out-of-process child that reported nothing, and leaves out every child run in process', () => {
    const agents = [
      childUsage('external', { name: 'window name', external: false }),
      childUsage('local', { external: true }),
      // A notice that carries usage does not make a child run in process an out-of-process one.
      childUsage('local-reporting', { external: true, inputReported: 1, inputTokens: 5 }),
    ]
    const rows = resolveAgentRows(agents, [
      entry('external', { mode: 'external' }),
      entry('local', { mode: 'continuable', label: 'draft' }),
      entry('local-reporting', { mode: 'continuable', label: 'draft', name: 'drafter' }),
    ])
    expect(rows.map(row => [row.key, row.name])).toEqual([['subagent:external', 'window name']])
  })

  it('falls back to the window catalog entry and then to the child Session id', () => {
    const rows = resolveAgentRows([
      childUsage('known', { name: 'reviewer', external: true }),
      childUsage('unnamed', { external: true }),
      childUsage('unknown-input', { inputReported: 1, inputTokens: 3 }),
      childUsage('unknown-output', { outputReported: 1, outputTokens: 3 }),
      childUsage('unknown-silent'),
      childUsage('local', { name: 'drafter', external: false, inputReported: 1, inputTokens: 8 }),
    ], undefined)
    expect(rows.map(row => [row.key, row.name])).toEqual([
      ['subagent:known', 'reviewer'],
      ['subagent:unnamed', 'unnamed'],
      ['subagent:unknown-input', 'unknown-input'],
      ['subagent:unknown-output', 'unknown-output'],
    ])
    expect(resolveAgentRows([], [])).toEqual([])
  })
})
