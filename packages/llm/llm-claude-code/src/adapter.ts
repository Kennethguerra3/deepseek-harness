/** The `ctx.llm` adapter of the Claude Code route: model catalog from the CLI, one CLI query per request. */
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk'
import { LlmAdapter, LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmReasoningEffortInfo, LlmResolvedModelInfo, StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { paysWithApiKey, signInRequired, subscriptionRequired } from './failure.ts'
import { discover, EFFORT_LEVELS, orAborted, streamTurn } from './query.ts'
import type { ClaudeCodeDiscovery, ClaudeCodeRuntime } from './query.ts'

/** Provider route id of the Claude Code CLI. */
export const PROVIDER = 'claude-code'

/** Marker Claude Code puts on a model id or resolved id that runs with the 1M-token context window. */
const EXTENDED_CONTEXT_MARKER = '[1m]'

const EFFORT_NAMES: Readonly<Record<typeof EFFORT_LEVELS[number], string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

/** Why the account Claude Code reports cannot serve this route. */
type AccountProblem = 'signed-out' | 'not-subscription'

/** One answer of the CLI, what is wrong with its account if anything, and when it was read. */
interface Reading {
  readonly value: ClaudeCodeDiscovery
  readonly problem: AccountProblem | undefined
  readonly readAt: number
}

/** Who asks for a reading: the model catalog, or a request about to be sent. */
type Purpose = 'catalog' | 'request'

/**
 * Check that requests would be paid by a Claude subscription. A signed-out CLI reports no account at all; a CLI
 * that uses an API key, or another backend, reports no subscription.
 */
function accountProblem({ account }: ClaudeCodeDiscovery): AccountProblem | undefined {
  const reportsNothing = account.email === undefined && account.subscriptionType === undefined
    && account.tokenSource === undefined && account.apiKeySource === undefined
  if (reportsNothing) return 'signed-out'
  const subscribed = account.subscriptionType !== undefined && account.subscriptionType.length > 0
  if (paysWithApiKey(account.apiKeySource) || !subscribed || account.apiProvider !== 'firstParty') return 'not-subscription'
  return undefined
}

function accountFailure(problem: AccountProblem): LlmError {
  return problem === 'signed-out' ? signInRequired() : subscriptionRequired()
}

/** Model route that answers each request with one query of the signed-in Claude Code CLI. */
export class ClaudeCodeAdapter extends LlmAdapter {
  private cached: Reading | undefined
  private pending: Promise<Reading> | undefined

  /**
   * @param runtime - SDK, configuration, process owner, and lifetime of the route.
   * @param now - clock for the age of a reading, in milliseconds.
   */
  constructor(private readonly runtime: ClaudeCodeRuntime, private readonly now: () => number) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.runtime.config.displayName }
  }

  /** Read the CLI once for every caller that asks while the read runs, and keep the answer. */
  private read(): Promise<Reading> {
    this.pending ??= discover(this.runtime).then((value) => {
      const reading = { value, problem: accountProblem(value), readAt: this.now() }
      this.cached = reading
      return reading
    }).finally(() => { this.pending = undefined })
    return this.pending
  }

  /**
   * The kept reading, when this caller may use it. No caller uses a reading past the configured age, so a changed
   * sign-in is noticed. The catalog reuses a good or bad one, so opening the model picker while signed out does not
   * start a process each time. A request never reuses a bad one, so signing in takes effect on the next message.
   */
  private kept(purpose: Purpose): Reading | undefined {
    const cached = this.cached
    if (cached === undefined || this.now() - cached.readAt > this.runtime.config.modelsMaxAgeMs) return undefined
    return purpose === 'catalog' || cached.problem === undefined ? cached : undefined
  }

  /**
   * The CLI's models and account.
   * @param purpose - who asks, which decides whether a kept reading serves.
   * @param signal - ends this caller's wait; a read other callers share keeps running.
   * @returns the kept answer, or a fresh one.
   * @throws {LlmError} `MISSING_CREDENTIAL` when the CLI is signed out or not signed in with a subscription;
   *   `ABORTED` when `signal` aborts first.
   */
  private async discovery(purpose: Purpose, signal?: AbortSignal): Promise<ClaudeCodeDiscovery> {
    let reading = this.kept(purpose)
    if (reading === undefined) {
      try {
        reading = await orAborted(this.read(), signal)
      } catch (error: unknown) {
        if (signal?.aborted === true) throw new LlmError('The Claude Code request was cancelled', 'ABORTED', { cause: error })
        throw error
      }
    }
    if (reading.problem !== undefined) throw accountFailure(reading.problem)
    return reading.value
  }

  private resolved(provider: string, model: string, listed: ModelInfo | undefined): LlmResolvedModelInfo {
    const extended = model.includes(EXTENDED_CONTEXT_MARKER) || listed?.resolvedModel?.includes(EXTENDED_CONTEXT_MARKER) === true
    const described = listed !== undefined && listed.description.length > 0
    const efforts: LlmReasoningEffortInfo[] = EFFORT_LEVELS
      .filter(level => listed?.supportedEffortLevels?.includes(level) === true)
      .map(level => ({ id: ReasoningEffortId(level), name: EFFORT_NAMES[level] }))
    return {
      provider,
      id: model,
      name: listed?.displayName ?? model,
      ...described ? { description: listed.description } : {},
      inputModalities: ['text'],
      context: { contextWindow: extended ? this.runtime.config.extendedContextWindow : this.runtime.config.contextWindow },
      ...efforts.length === 0 ? {} : { reasoning: { efforts } },
    }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const { models } = await this.discovery('catalog')
    return models.map((listed) => {
      const { context: _context, reasoning: _reasoning, ...info } = this.resolved(provider, listed.value, listed)
      return info
    })
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    const { models } = await this.discovery('request', signal)
    return this.resolved(provider, model, models.find(listed => listed.value === model))
  }

  /**
   * Stream one response through a new CLI process.
   * @param options - the request; `signal` cancels it and ends the process.
   * @returns the response chunks.
   */
  override async* stream(options: GenerateOptions): AsyncGenerator<StreamChunk, void> {
    const { models } = await this.discovery('request', options.signal)
    const adaptiveThinking = models.find(listed => listed.value === options.model)?.supportsAdaptiveThinking === true
    yield* streamTurn(this.runtime, options, adaptiveThinking)
  }
}
