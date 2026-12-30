/**
 * The `ctx.llm` adapter of one read-only agent CLI route. It answers only the conversation of a Session: each request
 * runs the CLI once, in the Session's folder, with the whole conversation as its task.
 *
 * @module @deepseek-ai/dsh-llm-agent-cli/adapter
 */

import { EMPTY_RESPONSE_CODE, LlmAdapter, LlmError, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions, LlmModelBadge, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, ResolvedRetryPolicy, StreamChunk,
  TokenUsage,
} from '@deepseek-ai/dsh-llm'
import { agentCliFailure, type AgentCliDriver, type AgentCliRequest } from './driver.ts'
import { renderPrompt } from './prompt.ts'

/** Model id that runs the CLI with its own model setting. */
export const DEFAULT_MODEL = 'default'

/** Label beside every model of these routes in the model picker. */
const READ_ONLY_BADGE: LlmModelBadge = {
  text: {
    en: 'Read-only',
    zh: '只读',
    ja: '読み取り専用',
    es: 'Solo lectura',
    fr: 'Lecture seule',
    de: 'Nur Lesen',
    ru: 'Только чтение',
    pt: 'Somente leitura',
  },
  tone: 'warning',
}

/**
 * What the model picker says under every model of these routes. The field takes one text, so it is in English, as the
 * names and descriptions of the other routes are.
 */
const MODEL_DESCRIPTION = 'Answers through the CLI, read-only. dsh\'s tools are not available with this model.'

/** Running an agent again is neither free nor safe to repeat, so no failure is retried. */
const NO_RETRY: ResolvedRetryPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'llm-agent-cli: retryPolicy')

/** The local folder of the Session a request belongs to. */
export interface SessionFolders {
  /**
   * @param sessionId - the Session the request names; undefined for a request outside a Session.
   * @returns the absolute local folder the Session's tool calls use.
   * @throws {LlmError} `AGENT_CLI_NO_WORKSPACE` when there is no such Session, it works on an execution host, or its
   *   folder does not exist.
   */
  folder(sessionId: GenerateOptions['sessionId']): string
}

/** One route of the adapter. */
export interface AgentCliRoute {
  /** Provider name in the model picker. */
  readonly displayName: string
  /** The program that runs the CLI. */
  readonly driver: AgentCliDriver
  /** Model ids the CLI accepts besides {@link DEFAULT_MODEL}; empty when it takes its model from its own setting only. */
  readonly models: readonly string[]
  /** Context window shown for every model, in tokens. */
  readonly contextWindow: number
  /** Where each request runs. */
  readonly folders: SessionFolders
  /**
   * What the CLI can and cannot do on this route, as the Markdown section that opens every task text, such as
   * `ACP_ROUTE_INSTRUCTIONS` for the CLIs of the ACP catalog.
   */
  readonly instructions: string
}

/** Model route that answers a Session's conversation through one installed agent CLI, read-only. */
export class AgentCliAdapter extends LlmAdapter {
  /** @param route - the CLI, its models, and where its requests run. */
  constructor(private readonly route: AgentCliRoute) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.route.displayName }
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return NO_RETRY
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const models = [DEFAULT_MODEL, ...this.route.models]
    return Promise.resolve(models.map(model => ({ ...this.info(provider, model), badge: READ_ONLY_BADGE })))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return new Promise((resolve) => {
      this.cliModel(model)
      resolve({ ...this.info(provider, model), context: { contextWindow: this.route.contextWindow } })
    })
  }

  /**
   * Stream one answer through a new CLI process.
   * @param options - the request; `signal` cancels it and ends the process.
   * @returns the answer as one text block.
   */
  override async* stream(options: GenerateOptions<string>): AsyncGenerator<StreamChunk, void> {
    const request = this.request(options)
    let text = ''
    let usage: TokenUsage | undefined
    let reason: 'stop' | 'max-tokens' | undefined
    for await (const event of this.route.driver.run(request)) {
      switch (event.type) {
        case 'text':
          if (text.length === 0) yield { type: 'block-start', index: 0, blockType: 'text' }
          text += event.text
          yield { type: 'text-delta', index: 0, text: event.text }
          break
        case 'usage':
          usage = event.usage
          break
        case 'finish':
          reason = event.reason
          break
      }
    }
    if (reason === undefined) {
      throw agentCliFailure(`${this.route.driver.product} ended without finishing its answer`, 'AGENT_CLI_FAILED')
    }
    if (text.length === 0) throw new LlmError(`${this.route.driver.product} sent no answer`, EMPTY_RESPONSE_CODE)
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    if (usage !== undefined) yield { type: 'usage', usage }
    yield { type: 'finish', reason: { kind: reason } }
  }

  private info(provider: string, model: string): LlmModelInfo {
    return {
      provider,
      id: model,
      name: model === DEFAULT_MODEL ? this.route.driver.product : model,
      description: MODEL_DESCRIPTION,
      inputModalities: ['text'],
    }
  }

  /** The model id the CLI receives; undefined for its own setting. */
  private cliModel(model: string): string | undefined {
    if (model === DEFAULT_MODEL) return undefined
    if (this.route.models.includes(model)) return model
    throw new LlmError(
      `${this.route.displayName} has no model "${model}". Add it to \`models\` in the settings of this model route, or choose another model.`,
      'UNKNOWN_MODEL',
    )
  }

  /**
   * Check a request before anything starts, and turn it into the CLI's request.
   * @throws {LlmError} `UNSUPPORTED_OPTION` for an auxiliary request, a temperature, or stop sequences;
   *   `UNSUPPORTED_REASONING_EFFORT` for a reasoning effort; `UNKNOWN_MODEL`, `AGENT_CLI_NO_WORKSPACE`,
   *   `UNSUPPORTED_CONTENT`, or `INVALID_REQUEST` from the model, the folder, or the conversation.
   */
  private request(options: GenerateOptions<string>): AgentCliRequest {
    const { displayName } = this.route
    // Titles, summaries, and other auxiliary requests would each run the CLI on the user's plan; none is served.
    if (options.purpose !== undefined) {
      throw new LlmError(
        `${displayName} answers only the conversation itself, so it does not serve "${options.purpose}" requests. `
        + 'Choose another model for this task in Settings.',
        'UNSUPPORTED_OPTION',
      )
    }
    if (options.temperature !== undefined) throw new LlmError(`${displayName} cannot set a temperature`, 'UNSUPPORTED_OPTION')
    if (options.stop !== undefined && options.stop.length > 0) {
      throw new LlmError(`${displayName} cannot set stop sequences`, 'UNSUPPORTED_OPTION')
    }
    if (options.reasoningEffort !== undefined) {
      throw new LlmError(`${displayName} cannot set a reasoning effort`, 'UNSUPPORTED_REASONING_EFFORT')
    }
    const model = this.cliModel(options.model)
    const cwd = this.route.folders.folder(options.sessionId)
    return {
      prompt: renderPrompt(options, this.route.instructions),
      cwd,
      model,
      signal: options.signal ?? new AbortController().signal,
    }
  }
}
