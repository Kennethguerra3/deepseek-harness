/** The usage limits Claude Code reports with a request become windows for the route's registration, and nothing else. */
import { describe, expect, it, vi } from 'vitest'
import type { SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk'
import { QuotaRelay, quotaWindow } from '../src/quota.ts'

const AT = 1_767_000_000_000

describe('quotaWindow', () => {
  it('names the period, the state, the share used, and the renewal time in milliseconds', () => {
    expect(quotaWindow({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.25, resetsAt: 1_767_003_600 }, AT)).toEqual({
      window: 'five-hour', state: 'ok', used: 0.25, resetsAt: 1_767_003_600_000, observedAt: AT,
    })
    expect(quotaWindow({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.9 }, AT)).toEqual({
      window: 'weekly', state: 'warning', used: 0.9, observedAt: AT,
    })
    for (const rateLimitType of ['seven_day_opus', 'seven_day_sonnet'] as const) {
      expect(quotaWindow({ status: 'rejected', rateLimitType }, AT)).toEqual({ window: 'weekly-model', state: 'reached', observedAt: AT })
    }
  })

  it('calls a period it does not name `other`, and drops numbers it cannot show', () => {
    expect(quotaWindow({ status: 'rejected', rateLimitType: 'overage', utilization: 1.5, resetsAt: Number.NaN }, AT)).toEqual({
      window: 'other', state: 'reached', observedAt: AT,
    })
    expect(quotaWindow({ status: 'allowed', utilization: -0.1, resetsAt: 0 }, AT)).toEqual({ window: 'other', state: 'ok', observedAt: AT })
  })

  it('ignores a status it does not know', () => {
    const unknown = JSON.parse('{"status":"throttled","utilization":0.5}') as SDKRateLimitInfo
    expect(quotaWindow(unknown, AT)).toBeUndefined()
  })
})

describe('QuotaRelay', () => {
  it('hands reports to the attached registration until it detaches', () => {
    const relay = new QuotaRelay(() => AT)
    const first = { reportQuota: vi.fn() }
    const second = { reportQuota: vi.fn() }
    relay.report({ status: 'allowed' })
    const detachFirst = relay.attach(first)
    relay.report({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5 })
    expect(first.reportQuota).toHaveBeenCalledWith({ window: 'five-hour', state: 'ok', used: 0.5, observedAt: AT })

    // A late detacher leaves a newer registration alone.
    const detachSecond = relay.attach(second)
    detachFirst()
    relay.report({ status: 'rejected' })
    expect(second.reportQuota).toHaveBeenCalledWith({ window: 'other', state: 'reached', observedAt: AT })
    detachSecond()
    relay.report({ status: 'allowed' })
    relay.report(JSON.parse('{"status":"throttled"}') as SDKRateLimitInfo)
    expect(first.reportQuota).toHaveBeenCalledTimes(1)
    expect(second.reportQuota).toHaveBeenCalledTimes(1)
  })
})
