/** A Claude Code query's messages translate to the chunks of exactly one model response. */
import { describe, expect, it } from 'vitest'
import type { SDKMessage, SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk'
import { translateClaudeCodeStream } from '../src/stream.ts'
import { SIGN_IN_REQUIRED_MESSAGE, SUBSCRIPTION_REQUIRED_MESSAGE } from '../src/failure.ts'
import { indexToolNames, modelToolName } from '../src/tool-names.ts'
import { collect, event, message, textReply } from './fakes.ts'

const LONG_NAME = 'n'.repeat(64)

async function* from(messages: readonly SDKMessage[]): AsyncGenerator<SDKMessage, void> {
  yield* messages
}
const tools = indexToolNames([{ name: 'read', description: '', parameters: {} }, { name: LONG_NAME, description: '', parameters: {} }])
const ignoreLimits = (_info: SDKRateLimitInfo): void => {}
const translate = (messages: readonly SDKMessage[], onRateLimit = ignoreLimits) => (
  collect(translateClaudeCodeStream(from(messages), tools, onRateLimit))
)

describe('Claude Code stream translation', () => {
  it('streams a text reply, reports disjoint usage before finish, and reads nothing after the response ends', async () => {
    const after = message({ type: 'result', subtype: 'success' })
    expect(await translate([...textReply('ok'), after])).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'ok' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } },
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 11, cacheReadTokens: 5, cacheWriteTokens: 7, totalTokens: 26 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('assembles reasoning, text, and tool calls in first-seen order and restores harness tool names', async () => {
    const chunks = await translate([
      message({ type: 'system', subtype: 'init', apiKeySource: 'none' }),
      message({ type: 'system', subtype: 'status', status: 'requesting' }),
      event({ type: 'message_start', message: { id: 'msg_1', usage: { input_tokens: null, output_tokens: 0 } } }),
      event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
      event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } }),
      event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me ' } }),
      event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'check.' } }),
      event({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }),
      event({ type: 'content_block_stop', index: 0 }),
      event({ type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'x' } }),
      event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ignored' } }),
      event({ type: 'content_block_stop', index: 1 }),
      event({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'mcp__dsh__read', input: {} } }),
      event({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '' } }),
      event({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":' } }),
      event({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"a.txt"}' } }),
      event({ type: 'content_block_stop', index: 2 }),
      event({ type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'toolu_2', name: modelToolName(LONG_NAME), input: {} } }),
      event({ type: 'content_block_stop', index: 3 }),
      event({ type: 'ping' }),
      event({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } }),
      event({ type: 'message_stop' }),
    ])
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'Let me ' },
      { type: 'reasoning-delta', index: 0, text: 'check.' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Let me check.' } },
      { type: 'block-start', index: 1, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 1, id: 'toolu_1', name: 'read', argumentsDelta: '' },
      { type: 'tool-call-delta', index: 1, id: 'toolu_1', argumentsDelta: '{"path":' },
      { type: 'tool-call-delta', index: 1, id: 'toolu_1', argumentsDelta: '"a.txt"}' },
      { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'toolu_1', name: 'read', arguments: '{"path":"a.txt"}' } },
      { type: 'block-start', index: 2, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 2, id: 'toolu_2', name: LONG_NAME, argumentsDelta: '' },
      { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'toolu_2', name: LONG_NAME, arguments: '{}' } },
      { type: 'usage', usage: { inputTokens: 0, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 9 } },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ])
  })

  it('omits a reasoning block that never carries text and ignores subagent events', async () => {
    const chunks = await translate([
      event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
      event({ type: 'content_block_stop', index: 0 }),
      event({ type: 'message_stop' }, 'toolu_parent'),
      ...textReply('hi'),
    ])
    expect(chunks.map(chunk => chunk.type)).toEqual(['block-start', 'text-delta', 'block-end', 'usage', 'finish'])
    expect(chunks[0]).toEqual({ type: 'block-start', index: 0, blockType: 'text' })
  })

  it.each([
    ['max_tokens', { kind: 'max-tokens' }],
    ['refusal', { kind: 'error', failure: { message: 'Claude declined to answer this request', code: 'CONTENT_REFUSED' } }],
    ['model_context_window_exceeded', { kind: 'error', failure: { message: 'The request exceeds the model context window', code: 'CONTEXT_WINDOW_EXCEEDED' } }],
    ['pause_turn', { kind: 'stop' }],
  ])('finishes a response that stops with %s', async (reason, finish) => {
    const reply = textReply('partial')
    reply[4] = event({ type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 2 } })
    expect((await translate(reply)).at(-1)).toEqual({ type: 'finish', reason: finish })
  })

  it('reports zero usage when the stream carries no counters', async () => {
    const reply = textReply('ok')
    reply[4] = event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: null } })
    expect((await translate(reply.slice(1))).at(-2)).toEqual({
      type: 'usage', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 },
    })
  })

  it('fails an empty normal stop as EMPTY_RESPONSE but lets an empty refusal finish', async () => {
    await expect(translate([event({ type: 'message_stop' })])).rejects.toMatchObject({ code: 'EMPTY_RESPONSE' })
    const refusal = [event({ type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 0 } }), event({ type: 'message_stop' })]
    expect((await translate(refusal)).at(-1)).toMatchObject({ reason: { kind: 'error' } })
  })

  it('raises the error Claude Code attaches to an assistant message, using the usage-limit report', async () => {
    const failed = (error: string, text: string) => message({ type: 'assistant', error, message: { content: [{ type: 'text', text }, { type: 'tool_use' }] } })
    await expect(translate([failed('authentication_failed', 'Please run /login')])).rejects.toMatchObject({
      code: 'MISSING_CREDENTIAL', message: SIGN_IN_REQUIRED_MESSAGE,
    })
    await expect(translate([
      message({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }),
      failed('rate_limit', ' Slow down '),
    ])).rejects.toMatchObject({ code: 'RATE_LIMIT', message: 'Claude Code: Slow down' })
    await expect(translate([
      message({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }),
      failed('rate_limit', 'You have hit your limit'),
    ])).rejects.toMatchObject({ code: 'QUOTA' })
  })

  it('hands each usage limit Claude Code reports to the caller and keeps translating', async () => {
    const limits: SDKRateLimitInfo[] = []
    const info: SDKRateLimitInfo = { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.8, resetsAt: 1_767_003_600 }
    const chunks = await translate([message({ type: 'rate_limit_event', rate_limit_info: info }), ...textReply('ok')], (limit) => {
      limits.push(limit)
    })
    expect(limits).toEqual([info])
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })

  it.each(['ANTHROPIC_API_KEY', 'apiKeyHelper', '/login managed key'])('relays nothing from a process that uses the API key of %s', async (apiKeySource) => {
    const init = message({ type: 'system', subtype: 'init', apiKeySource })
    const seen: string[] = []
    const reading = (async () => {
      for await (const chunk of translateClaudeCodeStream(from([init, ...textReply('ok')]), tools, ignoreLimits)) seen.push(chunk.type)
    })()
    await expect(reading).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL', message: SUBSCRIPTION_REQUIRED_MESSAGE })
    expect(seen).toEqual([])
  })

  it('passes over the assistant message of the response it is relaying, a subagent message, and messages that carry no response content', async () => {
    const reply = textReply('ok')
    const chunks = await translate([
      message({ type: 'auth_status', isAuthenticating: true, output: [] }),
      message({ type: 'tool_progress' }),
      message({ type: 'assistant', parent_tool_use_id: 'toolu_parent', message: { id: 'msg_other', content: [] } }),
      ...reply.slice(0, 4),
      message({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_1', content: [{ type: 'text', text: 'ok' }] } }),
      ...reply.slice(4),
    ])
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('fails when a response arrives whole instead of as events', async () => {
    const whole = message({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_2', content: [{ type: 'text', text: 'all at once' }] } })
    await expect(translate([whole])).rejects.toMatchObject({
      code: 'STREAM_CLOSED', message: 'Claude Code returned a response without its streaming events',
    })
    await expect(translate([...textReply('partial').slice(0, 3), whole])).rejects.toMatchObject({ code: 'STREAM_CLOSED' })
  })

  it('accepts a response that starts again before anything was relayed and fails one that starts again after', async () => {
    const reply = textReply('ok')
    expect((await translate([reply[0] as SDKMessage, ...reply])).map(chunk => chunk.type)).toEqual(['block-start', 'text-delta', 'block-end', 'usage', 'finish'])
    const seen: string[] = []
    const restarted = (async () => {
      const replayed = translateClaudeCodeStream(from([...reply.slice(0, 3), ...reply]), tools, ignoreLimits)
      for await (const chunk of replayed) seen.push(chunk.type)
    })()
    await expect(restarted).rejects.toMatchObject({
      code: 'STREAM_CLOSED', message: 'Claude Code restarted the response after part of it was relayed',
    })
    expect(seen).toEqual(['block-start', 'text-delta'])
    const closed = [...reply.slice(0, 4), ...reply]
    await expect(translate(closed)).rejects.toMatchObject({ code: 'STREAM_CLOSED' })
  })

  it('fails when authentication fails, when a result arrives first, and when the query ends early', async () => {
    await expect(translate([message({ type: 'auth_status', isAuthenticating: false, output: [], error: 'expired' })])).rejects.toMatchObject({
      code: 'MISSING_CREDENTIAL', cause: 'expired',
    })
    await expect(translate([message({ type: 'result', subtype: 'error_during_execution' })])).rejects.toMatchObject({
      code: 'STREAM_CLOSED', message: 'Claude Code ended the request without a model response (error_during_execution)',
    })
    await expect(translate(textReply('cut').slice(0, 3))).rejects.toMatchObject({
      code: 'STREAM_CLOSED', message: 'Claude Code closed the response before it completed',
    })
  })
})
