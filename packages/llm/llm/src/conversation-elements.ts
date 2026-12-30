/**
 * The element format of text-only routes that replay a conversation as one text, one `<dsh-message>` element per message
 * with `<dsh-tool-call>` elements inside an assistant message, and its escaping: content cannot open or close one of
 * those elements, and a value cannot leave the double-quoted attribute that holds it. Each route keeps its own message
 * loop, failures, and tool names; the element syntax and the escaping live here, so the routes cannot drift apart.
 *
 * @module @deepseek-ai/dsh-llm/conversation-elements
 */

import type { ContentBlock } from './types.ts'

/**
 * `<` that a reader could take as opening or closing a message or tool-call element: any letter case, with any
 * spacing, invisible format characters, and slashes before the name. A `<` that ends the text counts too, because
 * text joined after it could supply the name.
 */
const ELEMENT_START = /<(?=[\s\p{Cf}/]*(?:dsh-(?:message|tool-call)|$))/giu

/**
 * Keep content from closing the element that carries it or opening one of its own.
 * @param text - content of a message, a system prompt, or the arguments of a tool call.
 * @returns the text with each such `<` written as `&lt;`; every other character stays as it was.
 */
export function escapeElementText(text: string): string {
  return text.replace(ELEMENT_START, '&lt;')
}

/**
 * Write a value for a double-quoted attribute of a message or tool-call element.
 * @param value - an id or a name.
 * @returns the value with `&`, `"`, `<`, and `>` written as character references.
 */
export function escapeElementAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * What one block of a message adds to the body of its element. Reasoning is not replayed, and `LlmRuntime` removes file
 * and tool-change blocks before a text-only route; an image is left to the route, which has no text form for it.
 * @param block - a block of the message.
 * @param toolName - the name that a tool call shows the model, such as the name the route declares the tool under.
 * @returns the escaped text of a text block that is not empty, or one `<dsh-tool-call>` element for a tool call;
 *   undefined for any other block.
 */
export function blockElementText(block: ContentBlock, toolName: (name: string) => string): string | undefined {
  switch (block.type) {
    case 'text':
      return block.text.length > 0 ? escapeElementText(block.text) : undefined
    case 'tool-call': {
      const attributes = `id="${escapeElementAttribute(block.id)}" name="${escapeElementAttribute(toolName(block.name))}"`
      return `<dsh-tool-call ${attributes}>${escapeElementText(block.arguments)}</dsh-tool-call>`
    }
    default:
      return undefined
  }
}

/**
 * The attributes of a tool message's element.
 * @param toolCallId - the call that the message answers.
 * @param name - the tool's name as the call showed it to the model; undefined when no earlier assistant message records
 *   the call.
 * @param isError - whether the tool failed.
 * @returns `role="tool"`, `tool-call-id`, `name` when known, and `status="ok"` or `status="error"`, escaped and
 *   separated by spaces.
 */
export function toolMessageAttributes(toolCallId: string, name: string | undefined, isError: boolean): string {
  return [
    'role="tool"',
    `tool-call-id="${escapeElementAttribute(toolCallId)}"`,
    ...name === undefined ? [] : [`name="${escapeElementAttribute(name)}"`],
    `status="${isError ? 'error' : 'ok'}"`,
  ].join(' ')
}
