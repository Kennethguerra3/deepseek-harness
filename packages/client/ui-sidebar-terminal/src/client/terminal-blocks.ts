/** Command blocks the Host recognised in the shell output, marked on the left edge of their prompt rows. */
import type { IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import type { TerminalBlock, TerminalBlockUpdate } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import css from './terminal.module.css'

/** How a block ended, as its mark shows it. */
export type TerminalBlockState = 'running' | 'ok' | 'error' | 'ended'

/** A block whose mark was clicked, and the pointer position that opens its menu. */
export interface TerminalBlockTarget {
  readonly block: TerminalBlock
  readonly x: number
  readonly y: number
}

/** Direction of a step between block prompts. */
export type TerminalBlockDirection = 'previous' | 'next'

/**
 * Classify how a block ended, for the color of its mark.
 * @param block - a block as the Host last reported it.
 * @returns `running` without an outcome, `ok` for exit code 0, `error` for another exit code, and `ended` when the
 * shell reported no code.
 */
export function blockState(block: TerminalBlock): TerminalBlockState {
  if (block.outcome === undefined) return 'running'
  if (block.outcome.exitCode === 0) return 'ok'
  if (block.outcome.exitCode !== undefined) return 'error'
  return 'ended'
}

/** One duration formatter per copy locale; xterm asks for a block's label on every render of its row. */
const durations = new Map<string, Intl.NumberFormat>()

function durationFormat(locale: string): Intl.NumberFormat {
  let format = durations.get(locale)
  if (format === undefined) {
    format = new Intl.NumberFormat(locale, { style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 1 })
    durations.set(locale, format)
  }
  return format
}

/**
 * Describe a block for its mark's accessible name and tooltip.
 * @param block - a block as the Host last reported it.
 * @param t - terminal copy.
 * @returns the state, with the exit code and the duration in seconds once the command ended.
 */
export function blockLabel(block: TerminalBlock, t: PropsLocale<'sidebarTerminal'>['t']): string {
  const outcome = block.outcome
  if (outcome === undefined) return t('block.running')
  const duration = durationFormat(t('block.locale')).format(Math.max(0, outcome.endedAt - block.startedAt) / 1000)
  if (outcome.exitCode === 0) return t('block.succeeded', { duration })
  if (outcome.exitCode !== undefined) return t('block.failed', { code: String(outcome.exitCode), duration })
  return t('block.ended', { duration })
}

/** A block shown on the screen, with the marker and the decoration on its prompt row. */
interface ShownBlock {
  readonly block: TerminalBlock
  readonly marker: IMarker
  readonly decoration: IDecoration
}

/**
 * The marks of the blocks a terminal screen shows. Block positions are absolute normal-buffer rows that hold right after
 * the frame carrying them is written, so `apply` runs in that write's callback. A mark follows its row as output
 * scrolls; xterm drops it with the row when the row is cleared or trimmed. The marks only show state and open a menu:
 * nothing in a block runs anything.
 */
export class TerminalBlocks implements IDisposable {
  private readonly shown = new Map<number, ShownBlock>()
  private disposed = false

  /**
   * @param terminal - the screen's emulator, created with `allowProposedApi`.
   * @param describe - accessible name and tooltip of a block's mark.
   * @param open - opens the menu of a clicked mark.
   */
  constructor(
    private readonly terminal: Pick<Terminal, 'registerMarker' | 'registerDecoration' | 'buffer' | 'scrollToLine'>,
    private readonly describe: (block: TerminalBlock) => string,
    private readonly open: (target: TerminalBlockTarget) => void,
  ) {}

  /**
   * Apply the blocks a frame carries, right after the frame is written; nothing happens once disposed, since a late
   * write callback can arrive after the screen closed.
   * @param update - the changed blocks and the oldest sequence still kept.
   */
  apply(update: TerminalBlockUpdate): void {
    if (this.disposed) return
    for (const sequence of [...this.shown.keys()].filter(kept => kept < update.oldest)) this.remove(sequence)
    for (const block of update.changed) {
      this.remove(block.sequence)
      if (block.sequence >= update.oldest) this.show(block)
    }
  }

  /** Drop every mark before a snapshot replaces the screen; the snapshot brings the blocks still on it. */
  reset(): void {
    for (const sequence of [...this.shown.keys()]) this.remove(sequence)
  }

  /**
   * Scroll to the nearest block prompt above or below the top row of the viewport.
   * @param direction - which way to step.
   * @returns `false` when no prompt lies that way, or the viewport cannot move further down.
   */
  step(direction: TerminalBlockDirection): boolean {
    const buffer = this.terminal.buffer.active
    if (buffer.type !== 'normal') return false
    const top = buffer.viewportY
    const rows = [...this.shown.values()].map(entry => entry.marker.line).filter(row => row >= 0)
    let target: number | undefined
    if (direction === 'previous') target = Math.max(...rows.filter(row => row < top))
    else if (top < buffer.baseY) target = Math.min(...rows.filter(row => row > top))
    if (target === undefined || !Number.isFinite(target)) return false
    this.terminal.scrollToLine(target)
    return true
  }

  /** Remove every mark and ignore later frames. */
  dispose(): void {
    this.reset()
    this.disposed = true
  }

  private show(block: TerminalBlock): void {
    const position = block.position
    const buffer = this.terminal.buffer.active
    // The alternate screen has no history to mark; the Host sends the blocks it could not show once it closes.
    if (position === undefined || buffer.type !== 'normal' || position.prompt >= buffer.length) return
    const marker = this.terminal.registerMarker(position.prompt - (buffer.baseY + buffer.cursorY))
    const decoration = this.terminal.registerDecoration({ marker, x: 0, width: 1 })
    if (decoration === undefined) {
      marker.dispose()
      return
    }
    const entry: ShownBlock = { block, marker, decoration }
    decoration.onRender((element) => { this.paint(element, entry) })
    this.shown.set(block.sequence, entry)
  }

  private paint(element: HTMLElement, entry: ShownBlock): void {
    const label = this.describe(entry.block)
    element.classList.add(css.blockMark as string)
    element.dataset.state = blockState(entry.block)
    element.setAttribute('role', 'button')
    element.setAttribute('aria-label', label)
    element.title = label
    // xterm fires this on every render of the row, so the handler is replaced rather than added.
    element.onclick = (event) => { this.open({ block: entry.block, x: event.clientX, y: event.clientY }) }
  }

  private remove(sequence: number): void {
    const entry = this.shown.get(sequence)
    if (entry === undefined) return
    this.shown.delete(sequence)
    entry.decoration.dispose()
    entry.marker.dispose()
  }
}
