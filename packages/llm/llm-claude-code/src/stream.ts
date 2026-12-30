/**
 * Translation of one Claude Code query's messages into harness stream chunks. The query runs with partial messages
 * on, so the Messages API streaming events of the first model response arrive as `stream_event` messages; the
 * translation ends at that response's `message_stop`, before Claude Code acts on any tool call in it.
 */
import type { SDKMessage, SDKPartialAssistantMessage, SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk'
import { EMPTY_RESPONSE_CODE, LlmError, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, FinishReason, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { assistantFailure, paysWithApiKey, signInRequired, subscriptionRequired } from './failure.ts'
import { harnessToolName } from './tool-names.ts'
import type { ToolNameIndex } from './tool-names.ts'

type StreamEvent = SDKPartialAssistantMessage['event']
type StartedBlock = Extract<StreamEvent, { type: 'content_block_start' }>['content_block']
type StopReason = Extract<StreamEvent, { type: 'message_delta' }>['delta']['stop_reason']

/** One response block being assembled; `index` is absent until the block has emitted its start. */
type OpenBlock =
  | { kind: 'text'; index: number; text: string }
  | { kind: 'reasoning'; index: number | undefined; text: string }
  | { kind: 'tool-call'; index: number; id: ToolCallId; name: string; arguments: string }

/** Usage counters of one response; a field the stream has not reported yet is absent. */
interface UsageCounters {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
}

function mergeUsage(usage: UsageCounters, reported: {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}): void {
  if (typeof reported.input_tokens === 'number') usage.input = reported.input_tokens
  if (typeof reported.output_tokens === 'number') usage.output = reported.output_tokens
  if (typeof reported.cache_read_input_tokens === 'number') usage.cacheRead = reported.cache_read_input_tokens
  if (typeof reported.cache_creation_input_tokens === 'number') usage.cacheWrite = reported.cache_creation_input_tokens
}

function tokenUsage(usage: UsageCounters): TokenUsage {
  const inputTokens = usage.input ?? 0
  const outputTokens = usage.output ?? 0
  const cacheReadTokens = usage.cacheRead ?? 0
  const cacheWriteTokens = usage.cacheWrite ?? 0
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  }
}

/** Translate the API stop reason; a reason this build does not name ends the response as a plain stop. */
function finishReason(reason: StopReason): FinishReason {
  switch (reason) {
    case 'tool_use':
      return { kind: 'tool-calls' }
    case 'max_tokens':
      return { kind: 'max-tokens' }
    case 'refusal':
      return { kind: 'error', failure: { message: 'Claude declined to answer this request', code: 'CONTENT_REFUSED' } }
    case 'model_context_window_exceeded':
      return { kind: 'error', failure: { message: 'The request exceeds the model context window', code: 'CONTEXT_WINDOW_EXCEEDED' } }
    default:
      return { kind: 'stop' }
  }
}

function assembled(block: OpenBlock): ContentBlock {
  if (block.kind === 'text') return { type: 'text', text: block.text }
  if (block.kind === 'reasoning') return { type: 'reasoning', text: block.text }
  // The API sends no argument fragment for a call without arguments.
  return { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments.length > 0 ? block.arguments : '{}' }
}

/** Text of an assistant message Claude Code synthesized to report an error. */
function messageText(content: readonly { type: string; text?: unknown }[]): string {
  return content.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n').trim()
}

/** Chunk assembly state of one model response. */
class ResponseTranslation {
  private readonly open = new Map<number, OpenBlock>()
  private readonly usage: UsageCounters = {}
  private nextIndex = 0
  private stopReason: StopReason = null
  private messageId: string | undefined

  /** @param toolNames - tools of the request, by the name the model sees. */
  constructor(private readonly toolNames: ToolNameIndex) {}

  /**
   * Whether an assistant message is the response whose events this translation is relaying.
   * @param id - API id of the assistant message.
   * @returns false for a response that arrived without streaming events or replaced the streamed one.
   */
  relays(id: string): boolean {
    return this.messageId === id
  }

  /**
   * Translate one streaming event.
   * @param event - Messages API streaming event.
   * @returns the chunks it produces and whether the response ended.
   */
  accept(event: StreamEvent): { chunks: StreamChunk[]; done: boolean } {
    switch (event.type) {
      case 'message_start':
        // Claude Code can send the request again after a failed stream; what was already relayed cannot be taken back.
        if (this.nextIndex > 0 || this.open.size > 0) {
          throw new LlmError('Claude Code restarted the response after part of it was relayed', 'STREAM_CLOSED')
        }
        this.messageId = event.message.id
        mergeUsage(this.usage, event.message.usage)
        return { chunks: [], done: false }
      case 'content_block_start':
        return { chunks: this.start(event.index, event.content_block), done: false }
      case 'content_block_delta':
        return { chunks: this.delta(event.index, event.delta), done: false }
      case 'content_block_stop':
        return { chunks: this.stop(event.index), done: false }
      case 'message_delta':
        this.stopReason = event.delta.stop_reason
        mergeUsage(this.usage, event.usage)
        return { chunks: [], done: false }
      case 'message_stop':
        return { chunks: this.finish(), done: true }
      default:
        // An event type added by a later API version carries nothing this vocabulary has a chunk for.
        return { chunks: [], done: false }
    }
  }

  private start(apiIndex: number, block: StartedBlock): StreamChunk[] {
    switch (block.type) {
      case 'text': {
        const index = this.nextIndex++
        this.open.set(apiIndex, { kind: 'text', index, text: '' })
        return [{ type: 'block-start', index, blockType: 'text' }]
      }
      case 'thinking':
        // Claude Code can return reasoning blocks with no text; one starts only when its first text arrives.
        this.open.set(apiIndex, { kind: 'reasoning', index: undefined, text: '' })
        return []
      case 'tool_use': {
        const index = this.nextIndex++
        const id = ToolCallId(block.id)
        const name = harnessToolName(block.name, this.toolNames)
        this.open.set(apiIndex, { kind: 'tool-call', index, id, name, arguments: '' })
        return [
          { type: 'block-start', index, blockType: 'tool-call' },
          { type: 'tool-call-delta', index, id, name, argumentsDelta: '' },
        ]
      }
      default:
        // Server-tool and redacted blocks have no harness block; their deltas and stop are skipped with them.
        return []
    }
  }

  private delta(apiIndex: number, delta: Extract<StreamEvent, { type: 'content_block_delta' }>['delta']): StreamChunk[] {
    const block = this.open.get(apiIndex)
    if (block === undefined) return []
    if (delta.type === 'text_delta' && block.kind === 'text') {
      block.text += delta.text
      return [{ type: 'text-delta', index: block.index, text: delta.text }]
    }
    if (delta.type === 'thinking_delta' && block.kind === 'reasoning' && delta.thinking.length > 0) {
      const chunks: StreamChunk[] = []
      if (block.index === undefined) {
        block.index = this.nextIndex++
        chunks.push({ type: 'block-start', index: block.index, blockType: 'reasoning' })
      }
      block.text += delta.thinking
      chunks.push({ type: 'reasoning-delta', index: block.index, text: delta.thinking })
      return chunks
    }
    if (delta.type === 'input_json_delta' && block.kind === 'tool-call' && delta.partial_json.length > 0) {
      block.arguments += delta.partial_json
      return [{ type: 'tool-call-delta', index: block.index, id: block.id, argumentsDelta: delta.partial_json }]
    }
    return []
  }

  private stop(apiIndex: number): StreamChunk[] {
    const block = this.open.get(apiIndex)
    this.open.delete(apiIndex)
    if (block === undefined || block.index === undefined) return []
    return [{ type: 'block-end', index: block.index, block: assembled(block) }]
  }

  private finish(): StreamChunk[] {
    const reason = finishReason(this.stopReason)
    if (this.nextIndex === 0 && reason.kind === 'stop') {
      throw new LlmError('Claude Code returned a response without content', EMPTY_RESPONSE_CODE)
    }
    return [{ type: 'usage', usage: tokenUsage(this.usage) }, { type: 'finish', reason }]
  }
}

/**
 * Translate the messages of one Claude Code query into the chunks of one model response.
 * @param messages - the query's message stream; the caller closes the query once this generator returns or throws.
 * @param toolNames - tools of the request, by the name the model sees.
 * @param onRateLimit - receives each subscription usage limit that Claude Code reports during the request.
 * @returns the response chunks, ending with `usage` and `finish`.
 * @throws {LlmError} for an error Claude Code reports instead of a response, `MISSING_CREDENTIAL` when the CLI
 *   process reports that it uses an API key, and `STREAM_CLOSED` when the query
 *   ends before a response completes.
 */
export async function* translateClaudeCodeStream(
  messages: AsyncIterable<SDKMessage>,
  toolNames: ToolNameIndex,
  onRateLimit: (info: SDKRateLimitInfo) => void,
): AsyncGenerator<StreamChunk, void> {
  const response = new ResponseTranslation(toolNames)
  let limitReached = false
  for await (const message of messages) {
    switch (message.type) {
      case 'stream_event': {
        // Subagent events cannot occur with every built-in tool off; the guard keeps them out of this response.
        if (message.parent_tool_use_id !== null) break
        const { chunks, done } = response.accept(message.event)
        yield* chunks
        if (done) return
        break
      }
      case 'system':
        // The account was read by an earlier process; this one names the credential it uses itself.
        if (message.subtype === 'init' && paysWithApiKey(message.apiKeySource)) throw subscriptionRequired()
        break
      case 'rate_limit_event':
        limitReached = message.rate_limit_info.status === 'rejected'
        onRateLimit(message.rate_limit_info)
        break
      case 'auth_status':
        if (message.error !== undefined) throw signInRequired(message.error)
        break
      case 'assistant':
        if (message.error !== undefined) {
          throw assistantFailure(message.error, messageText(message.message.content), limitReached)
        }
        // With partial messages on, a response reaches this route as events first. One that arrives whole came from
        // a request Claude Code repeated without streaming, and relaying it could repeat or cut what was sent.
        if (message.parent_tool_use_id === null && !response.relays(message.message.id)) {
          throw new LlmError('Claude Code returned a response without its streaming events', 'STREAM_CLOSED')
        }
        break
      case 'result':
        throw new LlmError(
          `Claude Code ended the request without a model response (${message.subtype})`,
          'STREAM_CLOSED',
        )
      default:
        // Other session messages carry no response content.
        break
    }
  }
  throw new LlmError('Claude Code closed the response before it completed', 'STREAM_CLOSED')
}
