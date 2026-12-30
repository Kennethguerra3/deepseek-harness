/**
 * Validation of the token counts an out-of-process child reported. Settlement and the parent notice writer apply it,
 * so a provider only copies the numbers its child's protocol gave.
 *
 * @module
 */

import type { SubagentUsage } from './types.ts'

/** Whether a reported count can be a token count. */
function isTokenCount(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
}

/**
 * Keep the counts of a reported usage that are non-negative safe integers.
 * @param usage - the counts a provider copied from its child's protocol, possibly absent or out of range.
 * @returns the usable counts, or undefined when none is; a count the child did not report stays absent.
 */
export function settledUsage(usage: SubagentUsage | undefined): SubagentUsage | undefined {
  if (usage === undefined) return undefined
  const kept: SubagentUsage = {
    ...isTokenCount(usage.inputTokens) ? { inputTokens: usage.inputTokens } : {},
    ...isTokenCount(usage.outputTokens) ? { outputTokens: usage.outputTokens } : {},
  }
  return Object.keys(kept).length === 0 ? undefined : kept
}
