/** Plain-text projection of a terminal emulator buffer for readers that cannot render control sequences. */
import type { IBuffer, IBufferLine } from '@xterm/headless'
import type { TerminalScreenPage, TerminalScreenRequest } from './types.ts'

/**
 * Last buffer row that carries content: the cursor row or a later non-blank row.
 * @param buffer - active emulator buffer.
 * @returns absolute row index, or -1 for an empty buffer.
 */
export function lastContentRow(buffer: IBuffer): number {
  let row = buffer.length - 1
  const cursor = buffer.baseY + buffer.cursorY
  while (row > cursor && bufferRow(buffer, row).translateToString(true) === '') row--
  return row
}

/**
 * First row of the logical line that holds the cursor.
 * @param buffer - active emulator buffer.
 * @returns absolute index of the row where the cursor's wrapped line begins.
 */
export function cursorLineStart(buffer: IBuffer): number {
  let row = buffer.baseY + buffer.cursorY
  while (row > 0 && bufferRow(buffer, row).isWrapped) row--
  return row
}

/** A cell position in a buffer: absolute row and column. */
export interface ScreenPoint {
  readonly row: number
  readonly col: number
}

/**
 * Join wrapped rows into logical lines and trim each line's trailing cell padding.
 * @param buffer - active emulator buffer.
 * @param from - first absolute row, inclusive.
 * @param to - last absolute row, exclusive.
 * @returns logical lines in screen order; a range starting inside a wrapped line begins with that row.
 */
export function renderLines(buffer: IBuffer, from: number, to: number): string[] {
  return renderRange(buffer, { row: from, col: 0 }, { row: to - 1, col: Number.MAX_SAFE_INTEGER })
}

/**
 * Join wrapped rows between two cells into logical lines and trim each line's trailing cell padding.
 * @param buffer - emulator buffer.
 * @param from - first cell, inclusive.
 * @param to - last row, inclusive, ending before its `col` cell.
 * @returns logical lines in screen order; columns past a row's width select through its end.
 */
export function renderRange(buffer: IBuffer, from: ScreenPoint, to: ScreenPoint): string[] {
  const lines: string[] = []
  let current: string | undefined
  for (let row = Math.max(0, from.row); row <= Math.min(to.row, buffer.length - 1); row++) {
    const line = bufferRow(buffer, row)
    const start = row === from.row ? Math.min(from.col, line.length) : 0
    const end = row === to.row ? Math.min(to.col, line.length) : line.length
    const text = line.translateToString(false, start, end)
    if (current !== undefined && line.isWrapped) {
      current += text
      continue
    }
    if (current !== undefined) lines.push(current.trimEnd())
    current = text
  }
  if (current !== undefined) lines.push(current.trimEnd())
  return lines
}

/**
 * Select a newest-relative page and keep its newest bytes within the byte bound.
 * @param lines - logical lines in screen order.
 * @param request - newest-relative offset, line count and UTF-8 byte bound.
 * @returns the page; `truncated` reports dropped lines or a cut line within the selected range.
 */
export function pageLines(lines: readonly string[], request: TerminalScreenRequest): TerminalScreenPage {
  const end = Math.max(0, lines.length - request.offset)
  const begin = Math.max(0, end - request.count)
  const selected = lines.slice(begin, end)
  const encoder = new TextEncoder()
  let bytes = 0
  let first = selected.length
  while (first > 0) {
    const next = encoder.encode(selected[first - 1]).byteLength + (first === selected.length ? 0 : 1)
    if (bytes + next > request.maxBytes) break
    bytes += next
    first--
  }
  const kept = selected.slice(first)
  let truncated = first > 0
  if (kept.length === 0 && selected.length > 0) {
    kept.push(tailWithin(selected.at(-1) as string, request.maxBytes))
    truncated = true
  }
  return { text: kept.join('\n'), totalLines: lines.length, lineBegin: request.offset, lineEnd: request.offset + kept.length, truncated }
}

function bufferRow(buffer: IBuffer, row: number): IBufferLine {
  const line = buffer.getLine(row)
  /* v8 ignore next -- dense-buffer guard: every caller bounds row by buffer.length. */
  if (line === undefined) throw new Error(`Terminal buffer row ${row} is missing`)
  return line
}

function tailWithin(text: string, maxBytes: number): string {
  const parts = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), part => part.segment)
  let bytes = 0
  let start = parts.length
  while (start > 0) {
    const size = new TextEncoder().encode(parts[start - 1]).byteLength
    if (bytes + size > maxBytes) break
    bytes += size
    start--
  }
  return parts.slice(start).join('')
}

/**
 * Keep the leading whole graphemes of a text within a UTF-8 byte bound. The work grows with the bound, not the text,
 * and only the grapheme at the cut is segmented: a terminal program chooses the text and how often it is cut.
 * @param text - text to bound.
 * @param maxBytes - maximum UTF-8 bytes of the result.
 * @returns the longest grapheme-aligned prefix that fits.
 */
export function headWithin(text: string, maxBytes: number): string {
  // A UTF-16 unit takes at least one byte, so this prefix passes the bound unless it is the whole text. The second
  // unit past the bound keeps a surrogate pair at the cut whole.
  const prefix = text.slice(0, maxBytes + 2)
  if (Buffer.byteLength(prefix, 'utf8') <= maxBytes) return text
  const { read } = new TextEncoder().encodeInto(prefix, new Uint8Array(maxBytes))
  const cut = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(prefix).containing(read) as Intl.SegmentData
  return prefix.slice(0, cut.index)
}
