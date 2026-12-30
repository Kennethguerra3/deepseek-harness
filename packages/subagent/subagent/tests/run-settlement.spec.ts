import { describe, expect, it } from 'vitest'
import {
  settleRunResult,
} from '../src/index.ts'

const MAX_SUBAGENT_DIAGNOSTIC_BYTES = 4_096

describe('outcome mapping helpers', () => {
  it('bounds multibyte diagnostics and marks truncation', async () => {
    const exact = 'x'.repeat(MAX_SUBAGENT_DIAGNOSTIC_BYTES)
    const oversized = '权限'.repeat(MAX_SUBAGENT_DIAGNOSTIC_BYTES)
    const controller = new AbortController()
    const exactResult = await settleRunResult({
      attempt: async () => { throw new Error('provider failed') },
      collectOutput: () => [],
      collectDiagnostic: () => exact,
      cancelled: () => false,
      signal: controller.signal,
      onAbort: () => {},
    })
    expect(exactResult.diagnostic).toBe(exact)

    const result = await settleRunResult({
      attempt: async () => { throw new Error('provider failed') },
      collectOutput: () => [],
      collectDiagnostic: () => oversized,
      cancelled: () => false,
      signal: controller.signal,
      onAbort: () => {},
    })
    const limited = result.diagnostic ?? ''
    expect(Buffer.byteLength(limited, 'utf8'))
      .toBeLessThanOrEqual(MAX_SUBAGENT_DIAGNOSTIC_BYTES)
    expect(limited.endsWith('[diagnostic truncated]')).toBe(true)
    expect(limited).not.toContain('\uFFFD')
    expect(result.stopReason).toBe('error')
    expect(result.diagnostic).toBe(limited)
  })

  it('applies the same diagnostic rules to provider-returned results', async () => {
    const controller = new AbortController()
    const oversized = '权限'.repeat(MAX_SUBAGENT_DIAGNOSTIC_BYTES)
    const failed = await settleRunResult({
      attempt: () => Promise.resolve({
        output: [],
        diagnostic: oversized,
        stopReason: 'error',
      }),
      collectOutput: () => [],
      cancelled: () => false,
      signal: controller.signal,
      onAbort: () => {},
    })
    expect(Buffer.byteLength(failed.diagnostic ?? '', 'utf8'))
      .toBeLessThanOrEqual(MAX_SUBAGENT_DIAGNOSTIC_BYTES)
    expect(failed.diagnostic).toMatch(/\[diagnostic truncated\]$/)

    const plainFailure = await settleRunResult({
      attempt: () => Promise.resolve({ output: [], stopReason: 'error' }),
      collectOutput: () => [],
      cancelled: () => false,
      signal: controller.signal,
      onAbort: () => {},
    })
    expect(plainFailure).toEqual({ output: [], stopReason: 'error' })

    const cancelledAfterAttempt = await settleRunResult({
      attempt: () => Promise.resolve({ output: [], stopReason: 'completed' }),
      collectOutput: () => [{ type: 'text', text: 'partial' }],
      cancelled: () => true,
      signal: controller.signal,
      onAbort: () => {},
    })
    expect(cancelledAfterAttempt).toEqual({
      output: [{ type: 'text', text: 'partial' }],
      stopReason: 'aborted',
    })
  })

  it('keeps the usage a provider returned, or its snapshot when cancellation or failure settles the run', async () => {
    const controller = new AbortController()
    const base = { collectOutput: () => [], signal: controller.signal, onAbort: () => {} }
    const usage = { inputTokens: 120, outputTokens: 7 }
    const completed = await settleRunResult({
      ...base,
      attempt: () => Promise.resolve({ output: [], stopReason: 'completed', usage }),
      collectUsage: () => ({ inputTokens: 1 }),
      cancelled: () => false,
    })
    expect(completed).toEqual({ output: [], stopReason: 'completed', usage })

    const cancelledAfterAttempt = await settleRunResult({
      ...base,
      attempt: () => Promise.resolve({ output: [], stopReason: 'completed', usage }),
      collectUsage: () => ({ inputTokens: 1 }),
      cancelled: () => true,
    })
    expect(cancelledAfterAttempt).toEqual({ output: [], stopReason: 'aborted', usage })

    const cancelledWithSnapshot = await settleRunResult({
      ...base,
      attempt: () => Promise.reject(new Error('cancelled')),
      collectUsage: () => ({ outputTokens: 3 }),
      cancelled: () => true,
    })
    expect(cancelledWithSnapshot).toEqual({ output: [], stopReason: 'aborted', usage: { outputTokens: 3 } })

    const failed = await settleRunResult({
      ...base,
      attempt: () => Promise.reject(new Error('provider failed')),
      collectUsage: () => ({ inputTokens: 9, outputTokens: 0 }),
      cancelled: () => false,
    })
    expect(failed).toEqual({ output: [], stopReason: 'error', usage: { inputTokens: 9, outputTokens: 0 } })

    const failedWithoutUsage = await settleRunResult({
      ...base,
      attempt: () => Promise.reject(new Error('provider failed')),
      collectUsage: () => undefined,
      cancelled: () => false,
    })
    expect(failedWithoutUsage).toEqual({ output: [], stopReason: 'error' })
  })

  it('validates the usage of every path, so a provider only copies the numbers its child gave', async () => {
    const controller = new AbortController()
    const base = { collectOutput: () => [], signal: controller.signal, onAbort: () => {} }
    const completed = await settleRunResult({
      ...base,
      attempt: () => Promise.resolve({ output: [], stopReason: 'completed', usage: { inputTokens: -1, outputTokens: 4 } }),
      cancelled: () => false,
    })
    expect(completed).toEqual({ output: [], stopReason: 'completed', usage: { outputTokens: 4 } })

    const unusable = await settleRunResult({
      ...base,
      attempt: () => Promise.resolve({ output: [], stopReason: 'max-tokens', usage: { inputTokens: 1.5, outputTokens: Number.NaN } }),
      cancelled: () => false,
    })
    expect(unusable).toEqual({ output: [], stopReason: 'max-tokens' })

    // An unusable returned usage falls back to the snapshot when cancellation wins.
    const cancelled = await settleRunResult({
      ...base,
      attempt: () => Promise.resolve({ output: [], stopReason: 'completed', usage: { inputTokens: Number.MAX_SAFE_INTEGER + 2 } }),
      collectUsage: () => ({ inputTokens: 12, outputTokens: -2 }),
      cancelled: () => true,
    })
    expect(cancelled).toEqual({ output: [], stopReason: 'aborted', usage: { inputTokens: 12 } })

    const failed = await settleRunResult({
      ...base,
      attempt: () => Promise.reject(new Error('provider failed')),
      collectUsage: () => ({ outputTokens: -1 }),
      cancelled: () => false,
    })
    expect(failed).toEqual({ output: [], stopReason: 'error' })
  })
})
