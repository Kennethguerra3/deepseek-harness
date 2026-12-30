/**
 * The input side of a guarded run: bounds each protocol message and takes the child's session updates off the stream.
 * The ACP client drops an update it cannot parse and replaces an unknown tool status with none, so a guard behind it
 * would not notice either; it also prints dropped updates to the Host's stderr.
 *
 * @module @deepseek-ai/dsh-subagent-acp/guarded-input
 */

import { methods, type ToolKind } from '@agentclientprotocol/sdk'

/** One session update as a guard needs it. Updates that carry none of these are left out. */
export type ChildReport =
  | { readonly type: 'text'; readonly text: string }
  | {
    readonly type: 'tool-call'
    readonly id: string
    /** Undefined when the update did not name one. */
    readonly kind: ToolKind | undefined
    /** Whether the reported status means that the tool ran; undefined when the update did not name a status. */
    readonly ran: boolean | undefined
  }
  | { readonly type: 'config'; readonly options: readonly unknown[] }
  | { readonly type: 'unreadable' }

/** Bound and observers of {@link guardedInput}. */
export interface GuardedInputOptions {
  /** Longest accepted message, in bytes. */
  readonly maxMessageBytes: number
  /** Observes a longer message; the stream then errors with the result. */
  readonly onExceeded: () => Error
  readonly onReport: (report: ChildReport) => void
}

const NEWLINE = 0x0a

const TOOL_KINDS: ReadonlySet<unknown> = new Set<ToolKind>([
  'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other',
])

/** Every tool status, with whether it means that the tool ran. */
const TOOL_STATUSES: ReadonlyMap<unknown, boolean> = new Map([
  ['pending', false], ['failed', false], ['in_progress', true], ['completed', true],
])

const UNREADABLE: ChildReport = { type: 'unreadable' }

/**
 * Tell a tool kind that ACP defines from any other value.
 * @param value - a kind the child sent.
 * @returns whether ACP defines it.
 */
export function isToolKind(value: unknown): value is ToolKind {
  return TOOL_KINDS.has(value)
}

/**
 * Tell a JSON object or array from a primitive value.
 * @param value - any parsed JSON value.
 * @returns whether it is an object or array whose fields can be read.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readToolCall(update: Record<string, unknown>): ChildReport {
  const { sessionUpdate, toolCallId: id, title } = update
  const kind = update.kind ?? undefined
  const isNew = sessionUpdate === 'tool_call'
  // ACP reads a new call without a status as pending; an update without one leaves the status as it was.
  const status = update.status ?? (isNew ? 'pending' : undefined)
  if (typeof id !== 'string' || (isNew && typeof title !== 'string')) return UNREADABLE
  if (status !== undefined && !TOOL_STATUSES.has(status)) return UNREADABLE
  if (kind !== undefined && !isToolKind(kind)) return UNREADABLE
  return { type: 'tool-call', id, kind, ran: TOOL_STATUSES.get(status) }
}

/** Reads one `session/update`; an update type that ACP adds later is no report. */
function readUpdate(params: unknown): ChildReport | undefined {
  const update = isRecord(params) ? params.update : undefined
  if (!isRecord(update) || typeof update.sessionUpdate !== 'string') return UNREADABLE
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const { content } = update
      return isRecord(content) && content.type === 'text' && typeof content.text === 'string'
        ? { type: 'text', text: content.text }
        : undefined
    }
    case 'tool_call':
    case 'tool_call_update':
      return readToolCall(update)
    case 'config_option_update':
      return Array.isArray(update.configOptions) ? { type: 'config', options: update.configOptions } : UNREADABLE
    default:
      return undefined
  }
}

/** Decodes as the ACP client does, so that neither reads a message the other missed. */
function parse(line: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(line).trim())
  } catch (_notJson) {
    // A startup notice, for example.
    return undefined
  }
}

/**
 * Split the child's output into messages, report its session updates, and pass every request, response, and other
 * notification on. Anything else is dropped, because the ACP client would print it to the Host's stderr.
 * @param options - the message bound and the observers.
 * @returns the stream to put between the child's stdout and the ACP client.
 */
export function guardedInput(options: GuardedInputOptions): TransformStream<Uint8Array, Uint8Array> {
  const { maxMessageBytes, onExceeded, onReport } = options
  let parts: Uint8Array[] = []
  let length = 0
  const finishLine = (controller: TransformStreamDefaultController<Uint8Array>): void => {
    const line = Buffer.concat([...parts, Uint8Array.of(NEWLINE)])
    parts = []
    length = 0
    const message = parse(line)
    if (Array.isArray(message)) {
      // The ACP client takes no batches here; one could carry a tool call.
      onReport(UNREADABLE)
    } else if (isRecord(message) && message.method === methods.client.session.update) {
      const report = readUpdate(message.params)
      if (report !== undefined) onReport(report)
    } else if (isRecord(message) && ('method' in message || 'id' in message)) {
      controller.enqueue(line)
    }
  }
  return new TransformStream({
    transform(chunk, controller) {
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf(NEWLINE, start)
        const end = newline === -1 ? chunk.length : newline
        length += end - start
        if (length > maxMessageBytes) {
          controller.error(onExceeded())
          return
        }
        parts.push(chunk.subarray(start, end))
        if (newline !== -1) finishLine(controller)
        start = end + 1
      }
    },
    flush: finishLine,
  })
}
