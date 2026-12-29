/**
 * Links in terminal output: the file paths a line names, the web addresses a person may follow, and the cells a
 * match occupies. Parsing is pure; the provider reads only the emulator's buffer and never checks the disk, so a
 * path that does not exist still links and its preview reports the missing file.
 */
import type { IBufferRange, ILink, ILinkProvider } from '@xterm/xterm'

/* oxlint-disable typescript/no-non-null-assertion -- each match lies inside the text whose cells were recorded. */

/** A file path one line of terminal output names. */
export interface TerminalFileLink {
  /** UTF-16 offset of the match, location suffix included. */
  readonly index: number
  /** UTF-16 length of the match, location suffix included. */
  readonly length: number
  /** The path as written, without its location suffix. */
  readonly path: string
  /** One-based line the suffix names. A column after it stays inside the match, but file previews open at a line. */
  readonly line?: number
}

/** The part of an emulator cell links read; xterm's `IBufferCell` has it. */
export interface TerminalLinkCell {
  /** @returns the cell's characters, or `''` for an empty cell. */
  getChars(): string
  /** @returns 2 for a wide character, 0 for the cell after one, otherwise 1. */
  getWidth(): number
}

/** The part of an emulator row links read; xterm's `IBufferLine` has it. */
export interface TerminalLinkRow {
  /** Whether the row continues the row above it. */
  readonly isWrapped: boolean
  /** Number of cells in the row. */
  readonly length: number
  /** @param x - zero-based column. @returns the cell, or `undefined` past the row's end. */
  getCell(x: number): TerminalLinkCell | undefined
}

/** The part of an emulator buffer links read; xterm's `IBuffer` has it. */
export interface TerminalLinkBuffer {
  /** @param y - zero-based buffer row. @returns the row, or `undefined` outside the buffer. */
  getLine(y: number): TerminalLinkRow | undefined
  /** @returns an empty cell. */
  getNullCell(): TerminalLinkCell
}

// A path segment holds letters, marks, digits and `_ @ + ~ % . -`; spaces end a path, so paths with spaces never link.
const SEGMENT_CHAR = String.raw`[\p{L}\p{M}\p{N}_@+~%.\-]`
// A final segment ends in anything but a dot, so a sentence's closing period stays outside the path.
const FINAL_CHAR = String.raw`[\p{L}\p{M}\p{N}_@+~%\-]`
const SEPARATOR = String.raw`[\\/]`
// A path starts at the start of the line or after whitespace, a quote, an opening bracket or `= , ; | >`. A letter,
// digit, dot, slash or colon before it means the text belongs to a longer token, such as a URL or `host:path`.
const START = String.raw`(?<![^\s"'\x60(\[{<=,;|>])`
const PATH = `((?:[A-Za-z]:${SEPARATOR}|/)?(?:${SEGMENT_CHAR}+${SEPARATOR})*${SEGMENT_CHAR}*${FINAL_CHAR})`
// `:line`, `:line:column`, or the TypeScript compiler's `(line,column)`; only the line is captured.
const LOCATION = String.raw`(?::(\d+)(?::\d+)?|\((\d+)(?:,\s?\d+)?\))?`
// The match must not stop inside a longer token: no path character, separator, or dot followed by one comes next.
const END = `(?!${FINAL_CHAR}|${SEPARATOR}|\\.${FINAL_CHAR})`
const FILE_PATH = new RegExp(`${START}${PATH}${LOCATION}${END}`, 'gu')
const DRIVE = /^[A-Za-z]:/u
const EXTENSION = /\.([^.]*)$/u

/**
 * Find the file paths one line of terminal output names: absolute POSIX paths, Windows drive paths, and relative
 * paths with at least one separator and a file extension, each optionally followed by `:line`, `:line:column`, or
 * `(line,column)`. Web addresses, version numbers such as `1.2.3`, and paths under `~` never match.
 * @param text - one logical line, wrapped rows already joined.
 * @returns the paths in order of appearance; a column suffix belongs to the match but is not reported.
 */
export function findFileLinks(text: string): TerminalFileLink[] {
  const links: TerminalFileLink[] = []
  for (const match of text.matchAll(FILE_PATH)) {
    const path = match[1]!
    if (!namesFile(path)) continue
    const line = positive(match[2] ?? match[3])
    links.push({ index: match.index, length: match[0].length, path, ...(line === undefined ? {} : { line }) })
  }
  return links
}

/**
 * Whether a matched token is a path worth linking. A drive path always is; a POSIX absolute path needs two segments or
 * an extension, so command options such as `/s` stay plain; a relative path needs a separator and an extension.
 */
function namesFile(path: string): boolean {
  if (path.startsWith('~')) return false
  if (DRIVE.test(path)) return true
  const segments = path.split(/[\\/]/u).filter(segment => segment !== '')
  const extension = /\p{L}/u.test(EXTENSION.exec(segments.at(-1)!)?.[1] ?? '')
  return path.startsWith('/') ? segments.length > 1 || extension : segments.length > 1 && extension
}

function positive(digits: string | undefined): number | undefined {
  const value = digits === undefined ? 0 : Number.parseInt(digits, 10)
  return value > 0 ? value : undefined
}

/**
 * Whether a link may open the address: only `http:` and `https:` addresses leave the terminal.
 * @param uri - the address as written in the output.
 * @returns `true` for a parseable web address.
 */
export function isWebAddress(uri: string): boolean {
  try {
    const { protocol } = new URL(uri)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Whether a click follows a link. Links open only while the primary modifier is held, so a plain click still places
 * the cursor and selects text. Apple devices use Command, because Control-click opens the context menu there.
 * @param event - the click on the link.
 * @param commandKey - whether the primary modifier is Command.
 * @returns `true` when the click should open the link.
 */
export function followsLink(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>, commandKey: boolean): boolean {
  return commandKey ? event.metaKey : event.ctrlKey
}

/** The rows of one logical line and the cell of each UTF-16 unit of its text. */
export interface TerminalLogicalLine {
  readonly text: string
  /** Zero-based column and row of each unit, with the width of the cell it belongs to. */
  readonly cells: readonly { readonly x: number; readonly y: number; readonly width: number }[]
}

/** Joined rows stop growing past this many UTF-16 units, the window the web link addon also reads. */
const LINE_LIMIT = 2048

/**
 * Join the wrapped rows around one buffer row into the line the program printed. Trailing empty cells of each row are
 * dropped, an empty cell inside a row reads as a space, and the right half of a wide character adds no text.
 *
 * Reading starts at the line's first row and stops after the row that takes the text past 2048 UTF-16 units, so in
 * a longer wrapped line the rows after that point, and the paths on them, are not read.
 * @param buffer - the active buffer.
 * @param row - zero-based buffer row.
 * @returns the line's text and the cell behind each unit; empty when the row does not exist.
 */
export function logicalLine(buffer: TerminalLinkBuffer, row: number): TerminalLogicalLine {
  let top = row
  while (top > 0 && buffer.getLine(top)?.isWrapped === true) top -= 1
  let text = ''
  const cells: { x: number; y: number; width: number }[] = []
  for (let y = top; text.length < LINE_LIMIT; y += 1) {
    const line = buffer.getLine(y)
    if (line === undefined || (y > top && !line.isWrapped)) break
    let end = line.length
    while (end > 0 && cellAt(buffer, line, end - 1).getChars() === '') end -= 1
    for (let x = 0; x < end; x += 1) {
      const cell = cellAt(buffer, line, x)
      const width = cell.getWidth()
      if (width === 0) continue
      const chars = cell.getChars() || ' '
      for (let unit = 0; unit < chars.length; unit += 1) cells.push({ x, y, width })
      text += chars
    }
  }
  return { text, cells }
}

/** A cell of the row, or an empty one past the row's end. */
function cellAt(buffer: TerminalLinkBuffer, line: TerminalLinkRow, x: number): TerminalLinkCell {
  return line.getCell(x) ?? buffer.getNullCell()
}

/**
 * The buffer range a match covers, in the one-based inclusive coordinates xterm links use.
 * @param line - the logical line the match was found in.
 * @param index - UTF-16 offset of the match.
 * @param length - UTF-16 length of the match.
 * @returns the range from the first cell to the last cell of the match, wide cells included whole.
 */
export function rangeOf(line: TerminalLogicalLine, index: number, length: number): IBufferRange {
  const first = line.cells[index]!
  const last = line.cells[index + length - 1]!
  return { start: { x: first.x + 1, y: first.y + 1 }, end: { x: last.x + last.width, y: last.y + 1 } }
}

/** What the screen does with a file link. */
export interface TerminalFileLinkHandlers {
  /** Whether a click follows the link; see `followsLink`. */
  readonly follows: (event: MouseEvent) => boolean
  /** Open the path at the line it names; file previews take no column. */
  readonly open: (path: string, line: number | undefined) => void
  /** The pointer rests on a link. */
  readonly hover: (event: MouseEvent, text: string) => void
  /** The pointer left a link. */
  readonly leave: (event: MouseEvent, text: string) => void
}

/**
 * Link the file paths in the emulator's output.
 * @param terminal - the emulator whose active buffer is read when the pointer reaches a row.
 * @param handlers - the follow check, the opener, and the hover hint.
 * @returns a provider for `terminal.registerLinkProvider`.
 */
export function fileLinkProvider(
  terminal: { readonly buffer: { readonly active: TerminalLinkBuffer } }, handlers: TerminalFileLinkHandlers,
): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const line = logicalLine(terminal.buffer.active, y - 1)
      callback(findFileLinks(line.text).map((link): ILink => ({
        range: rangeOf(line, link.index, link.length),
        text: line.text.slice(link.index, link.index + link.length),
        activate: (event) => { if (handlers.follows(event)) handlers.open(link.path, link.line) },
        hover: handlers.hover,
        leave: handlers.leave,
      })))
    },
  }
}
/* oxlint-enable typescript/no-non-null-assertion */
