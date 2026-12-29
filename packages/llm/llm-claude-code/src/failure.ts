/** Translation of Claude Code failure reports into the harness failure codes. */
import type { SDKAssistantMessageError } from '@anthropic-ai/claude-agent-sdk'
import { isContextWindowExceededError, LlmError } from '@deepseek-ai/dsh-llm'

/** What a user without a Claude Code session is told to do. */
export const SIGN_IN_REQUIRED_MESSAGE = 'Claude Code is not signed in on this computer. Run `claude auth login` in a terminal, sign in with your Claude subscription, and send the message again.'

/**
 * The failure of a request Claude Code could not authenticate.
 * @param cause - underlying report, kept on the cause chain.
 * @returns a `MISSING_CREDENTIAL` failure that names the sign-in command.
 */
export function signInRequired(cause?: string): LlmError {
  return new LlmError(SIGN_IN_REQUIRED_MESSAGE, 'MISSING_CREDENTIAL', cause === undefined ? undefined : { cause })
}

/** What a user is told when Claude Code is signed in with something other than a Claude subscription. */
export const SUBSCRIPTION_REQUIRED_MESSAGE = 'Claude Code on this computer is not signed in with a Claude subscription, so this route would bill an API key or another provider instead. Run `claude auth login` in a terminal, choose the Claude subscription sign-in, and send the message again.'

/**
 * The failure of a request Claude Code would not pay for with a Claude subscription.
 * @returns a `MISSING_CREDENTIAL` failure that explains which sign-in this route needs.
 */
export function subscriptionRequired(): LlmError {
  return new LlmError(SUBSCRIPTION_REQUIRED_MESSAGE, 'MISSING_CREDENTIAL')
}

/** API key source Claude Code reports when no API key is in use. */
const NO_API_KEY = 'none'

/**
 * Whether Claude Code reports that an API key pays for its requests.
 * @param source - the `apiKeySource` of an account or of a session's init message; absent when not reported.
 * @returns true for any reported source other than none.
 */
export function paysWithApiKey(source: string | undefined): boolean {
  return source !== undefined && source !== NO_API_KEY
}

/** What Claude Code reports about who pays for its requests, in a discovery or in its status command. */
export interface PayingAccount {
  readonly subscriptionType?: string | undefined
  readonly apiKeySource?: string | undefined
  readonly apiProvider?: string | undefined
}

/**
 * Whether a Claude subscription pays for requests, the only sign-in this route accepts.
 * @param account - the reported plan, API key source, and backend.
 * @returns true for a named plan on Anthropic's own backend with no API key in use.
 */
export function paidBySubscription(account: PayingAccount): boolean {
  const { subscriptionType, apiKeySource, apiProvider } = account
  return subscriptionType !== undefined && subscriptionType.length > 0
    && !paysWithApiKey(apiKeySource) && apiProvider === 'firstParty'
}

/**
 * Classify the error Claude Code attached to an assistant message.
 * @param error - Claude Code's error class; a CLI set by `executable` can report one the installed SDK does not name.
 * @param detail - text of the message that carried it; may be empty.
 * @param limitReached - whether Claude Code reported the subscription usage limit as reached during this request.
 * @returns the failure to raise for the request.
 */
export function assistantFailure(error: SDKAssistantMessageError, detail: string, limitReached: boolean): LlmError {
  const message = detail.length > 0 ? `Claude Code: ${detail}` : `Claude Code reported ${error}`
  switch (error) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
      return signInRequired(message)
    case 'account_on_hold':
    case 'billing_error':
      return new LlmError(message, 'QUOTA')
    case 'rate_limit':
      // A reached plan limit lasts until its window resets, so it is not the transient rate limit retries are for.
      return new LlmError(message, limitReached ? 'QUOTA' : 'RATE_LIMIT')
    case 'overloaded':
    case 'server_error':
      return new LlmError(message, 'SERVER')
    case 'invalid_request':
      return new LlmError(message, isContextWindowExceededError(detail) ? 'CONTEXT_WINDOW_EXCEEDED' : 'INVALID_REQUEST')
    case 'model_not_found':
      return new LlmError(message, 'UNKNOWN_MODEL')
    case 'max_output_tokens':
    case 'unknown':
    default:
      // The class comes from the CLI process, whose version can differ from the SDK types; its text is kept.
      return new LlmError(message, 'UNKNOWN')
  }
}

/**
 * Wrap a failure thrown by the Agent SDK or the CLI process.
 * @param error - caught value.
 * @returns the same `LlmError`, or a `TRANSPORT` failure that keeps the value as its cause.
 */
export function transportFailure(error: unknown): LlmError {
  if (error instanceof LlmError) return error
  const detail = error instanceof Error ? error.message : String(error)
  return new LlmError(`Claude Code request failed: ${detail}`, 'TRANSPORT', { cause: error })
}
