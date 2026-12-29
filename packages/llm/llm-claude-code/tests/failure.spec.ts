/** Claude Code failure reports map to the harness failure codes a user or the retry policy acts on. */
import { describe, expect, it } from 'vitest'
import type { SDKAssistantMessageError } from '@anthropic-ai/claude-agent-sdk'
import { LlmError } from '@deepseek-ai/dsh-llm'
import {
  assistantFailure, SIGN_IN_REQUIRED_MESSAGE, signInRequired, SUBSCRIPTION_REQUIRED_MESSAGE, subscriptionRequired, transportFailure,
} from '../src/failure.ts'

describe('Claude Code failures', () => {
  it('tells a signed-out user which command signs in', () => {
    expect(SIGN_IN_REQUIRED_MESSAGE).toContain('`claude auth login`')
    const plain = signInRequired()
    expect(plain).toMatchObject({ code: 'MISSING_CREDENTIAL', message: SIGN_IN_REQUIRED_MESSAGE })
    expect(plain.cause).toBeUndefined()
    expect(signInRequired('401').cause).toBe('401')
  })

  it('tells a user signed in without a subscription what this route would bill instead', () => {
    expect(SUBSCRIPTION_REQUIRED_MESSAGE).toContain('not signed in with a Claude subscription')
    expect(subscriptionRequired()).toMatchObject({ code: 'MISSING_CREDENTIAL', message: SUBSCRIPTION_REQUIRED_MESSAGE })
  })

  it.each([
    ['authentication_failed', 'Invalid API key', false, 'MISSING_CREDENTIAL', SIGN_IN_REQUIRED_MESSAGE],
    ['oauth_org_not_allowed', '', false, 'MISSING_CREDENTIAL', SIGN_IN_REQUIRED_MESSAGE],
    ['account_on_hold', 'On hold', false, 'QUOTA', 'Claude Code: On hold'],
    ['billing_error', '', false, 'QUOTA', 'Claude Code reported billing_error'],
    ['rate_limit', 'Limit reached', true, 'QUOTA', 'Claude Code: Limit reached'],
    ['rate_limit', 'Slow down', false, 'RATE_LIMIT', 'Claude Code: Slow down'],
    ['overloaded', 'Overloaded', false, 'SERVER', 'Claude Code: Overloaded'],
    ['server_error', 'Oops', false, 'SERVER', 'Claude Code: Oops'],
    ['invalid_request', 'Prompt is too long for the model context window', false, 'CONTEXT_WINDOW_EXCEEDED', 'Claude Code: Prompt is too long for the model context window'],
    ['invalid_request', 'Bad field', false, 'INVALID_REQUEST', 'Claude Code: Bad field'],
    ['model_not_found', 'No such model', false, 'UNKNOWN_MODEL', 'Claude Code: No such model'],
    ['max_output_tokens', 'Too long', false, 'UNKNOWN', 'Claude Code: Too long'],
    ['unknown', 'What', false, 'UNKNOWN', 'Claude Code: What'],
  ] as const)('classifies %s (%s, limit reached %s) as %s', (error, detail, limitReached, code, message) => {
    expect(assistantFailure(error, detail, limitReached)).toMatchObject({ code, message })
  })

  it('keeps the text of an error class that only a newer CLI knows', () => {
    const stray: string = 'surprise'
    expect(assistantFailure(stray as SDKAssistantMessageError, 'New limit', false)).toMatchObject({ code: 'UNKNOWN', message: 'Claude Code: New limit' })
    expect(assistantFailure(stray as SDKAssistantMessageError, '', false)).toMatchObject({ code: 'UNKNOWN', message: 'Claude Code reported surprise' })
  })

  it('keeps an LlmError and wraps any other thrown value as a transport failure', () => {
    const known = new LlmError('known', 'SERVER')
    expect(transportFailure(known)).toBe(known)
    const thrown = new Error('spawn ENOENT')
    expect(transportFailure(thrown)).toMatchObject({ code: 'TRANSPORT', message: 'Claude Code request failed: spawn ENOENT', cause: thrown })
    expect(transportFailure('text')).toMatchObject({ code: 'TRANSPORT', message: 'Claude Code request failed: text', cause: 'text' })
  })
})
