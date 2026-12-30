/**
 * The subscription usage limits that Claude Code reports while it serves the route's requests. Each `rate_limit_event`
 * of a request becomes one window for `ctx.agentAccounts`, which Settings shows on the route's card. The route asks for
 * nothing more: no extra request, no usage endpoint, and no credential.
 */
import type { SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentCliAccountHandle, AgentQuotaState, AgentQuotaWindow, AgentQuotaWindowKind,
} from '@deepseek-ai/dsh-agent-accounts'

/**
 * The periods the Agent SDK names; any other, such as overage, is an unnamed period. The two per-model weekly limits,
 * `seven_day_opus` and `seven_day_sonnet`, share `weekly-model`, so the latest report of either replaces the other's.
 */
const WINDOWS: ReadonlyMap<string, AgentQuotaWindowKind> = new Map([
  ['five_hour', 'five-hour'],
  ['seven_day', 'weekly'],
  ['seven_day_opus', 'weekly-model'],
  ['seven_day_sonnet', 'weekly-model'],
])

const STATES: ReadonlyMap<string, AgentQuotaState> = new Map([
  ['allowed', 'ok'],
  ['allowed_warning', 'warning'],
  ['rejected', 'reached'],
])

/**
 * One window from the limit a request reported, built only from its known numbers and words.
 * @param info - the event's limit: a status, and when the SDK reports them, the period, the share used from 0 to 1, and
 *   the renewal time in seconds since the epoch.
 * @param observedAt - when the event arrived, in milliseconds since the epoch.
 * @returns the window, or undefined for a status this route does not know, which says nothing it can show.
 */
export function quotaWindow(info: SDKRateLimitInfo, observedAt: number): AgentQuotaWindow | undefined {
  const state = STATES.get(info.status)
  if (state === undefined) return undefined
  const { utilization, resetsAt, rateLimitType } = info
  const window = rateLimitType === undefined ? undefined : WINDOWS.get(rateLimitType)
  return {
    window: window ?? 'other',
    state,
    observedAt,
    ...typeof utilization === 'number' && utilization >= 0 && utilization <= 1 ? { used: utilization } : {},
    ...typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt: resetsAt * 1000 } : {},
  }
}

/** Hands the limits the route's requests report to its registration with `ctx.agentAccounts`, while there is one. */
export class QuotaRelay {
  private handle: Pick<AgentCliAccountHandle, 'reportQuota'> | undefined

  /** @param now - the clock that dates each report. */
  constructor(private readonly now: () => number) {}

  /**
   * Send later reports to `handle`.
   * @param handle - the route's registration.
   * @returns the detacher, which stops the reports unless another registration has replaced this one.
   */
  attach(handle: Pick<AgentCliAccountHandle, 'reportQuota'>): () => void {
    this.handle = handle
    return () => {
      if (this.handle === handle) this.handle = undefined
    }
  }

  /**
   * Report one limit a request received; without a registration, or for a status it does not know, nothing happens.
   * @param info - the limit of one `rate_limit_event`.
   */
  report(info: SDKRateLimitInfo): void {
    const window = quotaWindow(info, this.now())
    if (window !== undefined) this.handle?.reportQuota(window)
  }
}
