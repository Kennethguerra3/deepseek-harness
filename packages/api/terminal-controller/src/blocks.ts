/** Shell command blocks recognised from OSC 133 and OSC 7 marks on the Host's headless screen. */
import type { IDisposable, IMarker, Terminal as HeadlessTerminal } from '@xterm/headless'
import { headWithin, lastContentRow, pageLines, renderRange, type ScreenPoint } from './screen.ts'
import type { TerminalBlock, TerminalBlockPart, TerminalBlockPosition, TerminalBlockUpdate, TerminalScreenPage } from './types.ts'

/** Bounds that keep a terminal's block list small whatever the program writes. */
export interface TerminalBlockLimits {
  /** Retained blocks; the oldest is evicted first. */
  readonly maxBlocks: number
  /** UTF-8 bytes of command text kept per block; the start of the command is kept. */
  readonly maxCommandBytes: number
}

/** Units of an OSC 133 exit code field that are read: one more than `EXIT_CODE` accepts, so a longer field never matches. */
const EXIT_CODE_FIELD_LENGTH = 12
/** Longest accepted OSC 7 payload; up to `maxBlocks` directories travel in one frame. */
const MAX_DIRECTORY_LENGTH = 1024
/** Screen cells read per kept command byte; short lines of a long command are mostly padding. */
const COMMAND_CELLS_PER_BYTE = 4
const EXIT_CODE = /^-?\d{1,10}$/u
const FILE_URI = 'file://'

/** A marked row plus the cursor column at the mark. */
interface Anchor {
  readonly marker: IMarker
  readonly col: number
}

/** A prompt that has not started a command yet. */
interface Draft {
  readonly prompt: IMarker
  input?: Anchor
}

interface Tracked {
  readonly sequence: number
  readonly startedAt: number
  readonly command: TerminalBlock['command']
  readonly cwd: string | undefined
  readonly prompt: IMarker
  readonly output: Anchor
  outcome: TerminalBlock['outcome']
  end: Anchor | undefined
  /** False once any of its rows left the buffer; it never regains a position. */
  placed: boolean
}

/**
 * Track command blocks from shell-integration marks. A mark only changes this bounded list; it never triggers an
 * action. Duplicate and out-of-order marks are ignored, and marks written while the alternate buffer is active are
 * dropped.
 */
export class TerminalBlockTracker {
  private readonly blocks: Tracked[] = []
  private readonly changed = new Set<Tracked>()
  private readonly subscriptions: IDisposable[]
  private draft: Draft | undefined
  private count = 0
  private cwd: string | undefined

  /**
   * @param screen - headless emulator with the proposed API enabled; the tracker observes its parser.
   * @param limits - retained blocks and command bytes.
   */
  constructor(private readonly screen: HeadlessTerminal, private readonly limits: TerminalBlockLimits) {
    this.subscriptions = [
      screen.parser.registerOscHandler(133, (data) => { this.mark(data); return false }),
      screen.parser.registerOscHandler(7, (data) => { this.directory(data); return false }),
    ]
  }

  /**
   * Take the blocks changed since the last call. Clients cannot mark rows while the alternate buffer is active, so
   * changes wait for the normal buffer; each is then taken once, however often a program switches buffers.
   * @returns their rows as the buffer is applied now; undefined when none changed or the alternate buffer is active.
   */
  takeUpdate(): TerminalBlockUpdate | undefined {
    if (this.changed.size === 0 || this.screen.buffer.active.type !== 'normal') return undefined
    const changed = [...this.changed].map(block => this.publish(block))
    this.changed.clear()
    return { changed, oldest: this.oldest }
  }

  /**
   * Describe every retained block for a snapshot frame. One taken while the alternate buffer is active cannot be marked
   * yet, so its placed blocks count as changed and the next update carries them.
   * @returns all retained blocks with rows valid for the buffer as applied now.
   */
  snapshot(): TerminalBlockUpdate {
    if (this.screen.buffer.active.type !== 'normal') {
      for (const block of this.blocks.filter(candidate => candidate.placed)) this.changed.add(block)
    }
    return { changed: this.blocks.map(block => this.publish(block)), oldest: this.oldest }
  }

  /** Finish a running block without an exit code once the process has ended. */
  processEnded(): void {
    const running = this.running()
    if (running !== undefined) this.finish(running, undefined)
  }

  /**
   * Render one part of a retained block.
   * @param sequence - block ordinal.
   * @param part - typed command, or output read from the normal buffer.
   * @param maxBytes - UTF-8 bound; the newest bytes are kept.
   * @returns the text; undefined when the block is unknown, has no command, or lost its rows for output.
   */
  text(sequence: number, part: TerminalBlockPart, maxBytes: number): TerminalScreenPage | undefined {
    const block = this.blocks.find(candidate => candidate.sequence === sequence)
    if (block === undefined) return undefined
    if (part === 'command') {
      if (block.command === undefined) return undefined
      const lines = block.command.text.split('\n')
      const page = pageLines(lines, { offset: 0, count: lines.length, maxBytes })
      return { ...page, truncated: page.truncated || block.command.truncated }
    }
    if (!block.placed) return undefined
    const buffer = this.screen.buffer.normal
    const end = block.end === undefined ? { row: lastContentRow(buffer), col: Number.MAX_SAFE_INTEGER } : point(block.end)
    const lines = renderRange(buffer, point(block.output), end)
    while (lines.at(-1) === '') lines.pop()
    return pageLines(lines, { offset: 0, count: lines.length, maxBytes })
  }

  /** Stop observing marks and release every marker. */
  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose()
    this.discardDraft()
    for (const block of this.blocks) this.release(block)
    this.blocks.length = 0
    this.changed.clear()
  }

  private get oldest(): number {
    return this.blocks[0]?.sequence ?? this.count + 1
  }

  private mark(data: string): void {
    // Shells append parameters of any length, such as the command line, so only the fields read here are bounded.
    if (data.length > 1 && data[1] !== ';') return
    switch (data[0]) {
      case 'A': this.prompt(); break
      case 'B': this.input(); break
      case 'C': this.start(); break
      case 'D': this.end(data.slice(2, 2 + EXIT_CODE_FIELD_LENGTH).split(';', 1)[0] as string); break
      default: break
    }
  }

  private prompt(): void {
    const prompt = this.anchor()
    if (prompt === undefined) return
    const running = this.running()
    if (running !== undefined) this.finish(running, undefined)
    this.discardDraft()
    this.draft = { prompt: prompt.marker }
    // A prompt at or above a block's rows means the screen was cleared or reset under it.
    const row = prompt.marker.line
    for (const block of this.blocks) {
      if (block.prompt.line >= row || (block.end ?? block.output).marker.line > row) this.unplace(block)
    }
  }

  private input(): void {
    const draft = this.draft
    if (draft === undefined || draft.input !== undefined) return
    const input = this.anchor()
    if (input !== undefined) draft.input = input
  }

  private start(): void {
    const draft = this.draft
    if (draft === undefined) return
    const output = this.anchor()
    if (output === undefined) return
    this.draft = undefined
    const input = draft.input
    const inputKept = input?.marker.isDisposed !== true
    const command = input === undefined || !inputKept ? undefined : this.command(input, output)
    input?.marker.dispose()
    const block: Tracked = {
      sequence: ++this.count, startedAt: Date.now(), command, cwd: this.cwd,
      prompt: draft.prompt, output, outcome: undefined, end: undefined,
      placed: inputKept && !draft.prompt.isDisposed,
    }
    if (block.placed) {
      this.watch(block, block.prompt)
      this.watch(block, output.marker)
    } else {
      this.release(block)
    }
    this.blocks.push(block)
    this.changed.add(block)
    while (this.blocks.length > this.limits.maxBlocks) {
      const evicted = this.blocks.shift() as Tracked
      this.release(evicted)
      this.changed.delete(evicted)
    }
  }

  private end(code: string): void {
    const running = this.running()
    if (running === undefined || this.screen.buffer.active.type !== 'normal') return
    this.finish(running, EXIT_CODE.test(code) ? Number(code) : undefined)
  }

  private finish(block: Tracked, exitCode: number | undefined): void {
    block.outcome = { endedAt: Date.now(), ...exitCode === undefined ? {} : { exitCode } }
    this.changed.add(block)
    if (!block.placed) return
    const end = this.anchor()
    if (end === undefined) return
    block.end = end
    this.watch(block, end.marker)
    if (end.marker.line < block.output.marker.line) this.unplace(block)
  }

  private directory(data: string): void {
    if (data.length > MAX_DIRECTORY_LENGTH || this.screen.buffer.active.type !== 'normal' || !data.startsWith(FILE_URI)) return
    const slash = data.indexOf('/', FILE_URI.length)
    if (slash < 0) return
    try {
      this.cwd = windowsPath(decodeURIComponent(data.slice(slash)))
    } catch (_malformed: unknown) {
      // A malformed escape keeps the last valid directory; the value is informational only.
    }
  }

  private command(input: Anchor, output: Anchor): NonNullable<TerminalBlock['command']> {
    // Any program can print the marks in a tight loop, so the rows read are bounded too, blank ones included.
    const { maxCommandBytes } = this.limits
    const from = point(input)
    const to = point(output)
    const last = { row: from.row + Math.floor(COMMAND_CELLS_PER_BYTE * maxCommandBytes / this.screen.cols) + 1, col: this.screen.cols }
    const cut = to.row > last.row
    const text = renderRange(this.screen.buffer.active, from, cut ? last : to).join('\n').trimEnd()
    const kept = headWithin(text, maxCommandBytes)
    return { text: kept, truncated: cut || kept.length < text.length }
  }

  private running(): Tracked | undefined {
    const last = this.blocks.at(-1)
    return last?.outcome === undefined ? last : undefined
  }

  private anchor(): Anchor | undefined {
    // The emulator refuses markers while the alternate buffer is active.
    const marker = this.screen.registerMarker(0)
    return marker === undefined ? undefined : { marker, col: this.screen.buffer.active.cursorX }
  }

  private watch(block: Tracked, marker: IMarker): void {
    marker.onDispose(() => { this.unplace(block) })
  }

  private unplace(block: Tracked): void {
    if (!block.placed) return
    this.release(block)
    this.changed.add(block)
  }

  /** Drop a block's rows; clearing `placed` first keeps the marker disposal listeners from re-entering. */
  private release(block: Tracked): void {
    block.placed = false
    block.prompt.dispose()
    block.output.marker.dispose()
    block.end?.marker.dispose()
  }

  private discardDraft(): void {
    this.draft?.prompt.dispose()
    this.draft?.input?.marker.dispose()
    this.draft = undefined
  }

  private publish(block: Tracked): TerminalBlock {
    return {
      sequence: block.sequence,
      startedAt: block.startedAt,
      ...block.command === undefined ? {} : { command: block.command },
      ...block.cwd === undefined ? {} : { cwd: block.cwd },
      ...block.outcome === undefined ? {} : { outcome: block.outcome },
      ...block.placed ? { position: position(block) } : {},
    }
  }
}

function position(block: Tracked): TerminalBlockPosition {
  return {
    prompt: block.prompt.line,
    output: block.output.marker.line,
    ...block.end === undefined ? {} : { end: block.end.marker.line },
  }
}

function point(anchor: Anchor): ScreenPoint {
  return { row: anchor.marker.line, col: anchor.col }
}

/** `/C:/Users` from a Windows `file://` URI names the drive path `C:/Users`. */
function windowsPath(path: string): string {
  return /^\/[A-Za-z]:/u.test(path) ? path.slice(1) : path
}
