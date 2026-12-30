/** The usage limit line shows the window closest to stopping requests. */
import { describe, expect, it } from 'vitest'
import type { AgentQuotaWindow } from '@deepseek-ai/dsh-agent-accounts/types'
import { tightestWindow } from '../src/client/QuotaLine.tsx'

function window(fields: Partial<AgentQuotaWindow>): AgentQuotaWindow {
  return { window: 'other', state: 'ok', observedAt: 0, ...fields }
}

describe('tightestWindow', () => {
  it('prefers the most limiting state, then the largest share used, then the latest report', () => {
    const reached = window({ window: 'weekly', state: 'reached', used: 0.2 })
    const warning = window({ window: 'five-hour', state: 'warning', used: 0.9 })
    expect(tightestWindow([warning, reached])).toBe(reached)

    const unknownShare = window({ observedAt: 5 })
    const half = window({ used: 0.5 })
    const otherUnknown = window({ observedAt: 9 })
    expect(tightestWindow([unknownShare, half, otherUnknown])).toBe(half)
    expect(tightestWindow([half, unknownShare, otherUnknown].reverse())).toBe(half)
    expect(tightestWindow([unknownShare, otherUnknown])).toBe(otherUnknown)
  })

  it('finds nothing in an empty report', () => {
    expect(tightestWindow([])).toBeUndefined()
  })
})
