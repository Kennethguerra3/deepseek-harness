// @vitest-environment jsdom
/** Command block marks follow the Host's block updates on the screen's normal buffer. */
import { describe, expect, it, vi } from 'vitest'
import type { IBuffer, IBufferNamespace, IDecoration, IDecorationOptions, IEvent, IMarker, Terminal } from '@xterm/xterm'
import type { TerminalBlock } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { blockLabel, blockState, TerminalBlocks, type TerminalBlockTarget } from '../src/client/terminal-blocks.ts'
import css from '../src/client/terminal.module.css'
import { en, zh } from '../src/client/locales.ts'

const noListener = { dispose: () => {} }

class FakeMarker implements IMarker {
  static count = 0
  readonly id = ++FakeMarker.count
  isDisposed = false
  readonly onDispose: IEvent<void> = () => noListener
  constructor(public line: number) {}
  dispose(): void {
    this.isDisposed = true
    this.line = -1
  }
}

class FakeDecoration implements IDecoration {
  element: HTMLElement | undefined
  isDisposed = false
  readonly options = {}
  readonly renders: ((element: HTMLElement) => void)[] = []
  readonly onRender: IEvent<HTMLElement> = (listener) => {
    this.renders.push(listener)
    return noListener
  }
  readonly onDispose: IEvent<void> = () => noListener
  constructor(readonly marker: IMarker, readonly x: number | undefined, readonly width: number | undefined) {}
  dispose(): void { this.isDisposed = true }
  /** Render the decoration as xterm does on each refresh of its row. */
  render(): HTMLElement {
    const element = this.element ?? document.createElement('div')
    this.element = element
    for (const listener of this.renders) listener(element)
    return element
  }
}

/** The emulator surface the block marks use: markers count from the cursor, as xterm's do. */
function screen() {
  const buffer = { type: 'normal' as 'normal' | 'alternate', baseY: 0, cursorY: 0, viewportY: 0, length: 24 }
  const markers: FakeMarker[] = []
  const decorations: FakeDecoration[] = []
  let refuse = false
  const scrollToLine = vi.fn((_line: number) => {})
  const terminal: Pick<Terminal, 'registerMarker' | 'registerDecoration' | 'buffer' | 'scrollToLine'> = {
    buffer: { active: buffer as IBuffer } as IBufferNamespace,
    registerMarker: (offset = 0) => {
      const marker = new FakeMarker(buffer.baseY + buffer.cursorY + offset)
      markers.push(marker)
      return marker
    },
    registerDecoration: (options: IDecorationOptions) => {
      if (refuse) return undefined
      const decoration = new FakeDecoration(options.marker, options.x, options.width)
      decorations.push(decoration)
      return decoration
    },
    scrollToLine,
  }
  const opened: TerminalBlockTarget[] = []
  const blocks = new TerminalBlocks(terminal, block => `block ${block.sequence}`, (target) => { opened.push(target) })
  return {
    buffer, markers, decorations, scrollToLine, opened, blocks,
    refuse(next: boolean) { refuse = next },
    /** The decorations still shown, by the row of their marker. */
    shownRows: () => decorations.filter(decoration => !decoration.isDisposed).map(decoration => decoration.marker.line),
  }
}

const placed = (sequence: number, prompt: number, extra: Partial<TerminalBlock> = {}): TerminalBlock => ({
  sequence, startedAt: 1000, position: { prompt, output: prompt + 1 }, ...extra,
})

describe('block state and label', () => {
  it('reads the state from the outcome and its exit code', () => {
    expect(blockState(placed(1, 0))).toBe('running')
    expect(blockState(placed(1, 0, { outcome: { endedAt: 2000, exitCode: 0 } }))).toBe('ok')
    expect(blockState(placed(1, 0, { outcome: { endedAt: 2000, exitCode: 3 } }))).toBe('error')
    expect(blockState(placed(1, 0, { outcome: { endedAt: 2000 } }))).toBe('ended')
  })

  it('names the state, the exit code and the duration in the copy locale', () => {
    const t = makeTranslate(en)
    expect(blockLabel(placed(1, 0), t)).toBe('Running')
    expect(blockLabel(placed(1, 0, { outcome: { endedAt: 2500, exitCode: 0 } }), t)).toBe('Succeeded in 1.5 sec')
    expect(blockLabel(placed(1, 0, { outcome: { endedAt: 1040, exitCode: -2 } }), t)).toBe('Exit code -2 in 0 sec')
    // A Host clock that stepped back reads as no time at all.
    expect(blockLabel(placed(1, 0, { outcome: { endedAt: 500 } }), t)).toBe('Ended in 0 sec')
    expect(blockLabel(placed(1, 0, { outcome: { endedAt: 3000, exitCode: 1 } }), makeTranslate(zh))).toBe('退出码 1，用时 2秒')
  })

  it('creates one duration formatter per copy locale however often marks are painted', () => {
    const NumberFormat = Intl.NumberFormat
    const created = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (locale, options) { return new NumberFormat(locale, options) })
    try {
      // A locale no other case uses, so the shared formatters cannot hide the first creation.
      const t = makeTranslate({ ...en, 'block.locale': 'en-GB' })
      const block = placed(1, 0, { outcome: { endedAt: 2500, exitCode: 0 } })
      for (let index = 0; index < 5; index++) expect(blockLabel(block, t)).toContain('1.5')
      expect(created.mock.calls.map(([locale]) => locale)).toEqual(['en-GB'])
    } finally {
      created.mockRestore()
    }
  })
})

describe('block marks', () => {
  it('marks the prompt row of placed blocks on the left edge and paints their state', () => {
    const h = screen()
    h.buffer.baseY = 10
    h.buffer.cursorY = 5
    h.buffer.length = 34
    h.blocks.apply({ changed: [placed(1, 3), placed(2, 12, { command: { text: 'ls', truncated: false } })], oldest: 1 })
    expect(h.shownRows()).toEqual([3, 12])
    expect(h.decorations.map(decoration => [decoration.x, decoration.width])).toEqual([[0, 1], [0, 1]])
    const element = h.decorations[0]!.render()
    expect(element.classList.contains(css.blockMark!)).toBe(true)
    expect(element.dataset.state).toBe('running')
    expect(element.getAttribute('role')).toBe('button')
    expect(element.getAttribute('aria-label')).toBe('block 1')
    expect(element.title).toBe('block 1')
    element.dispatchEvent(new MouseEvent('click', { clientX: 4, clientY: 40 }))
    element.dispatchEvent(new MouseEvent('click', { clientX: 5, clientY: 41 }))
    expect(h.opened.map(target => [target.block.sequence, target.x, target.y])).toEqual([[1, 4, 40], [1, 5, 41]])
  })

  it('replaces the mark of a changed block and removes the mark of a block that lost its rows', () => {
    const h = screen()
    h.blocks.apply({ changed: [placed(1, 2), placed(2, 6)], oldest: 1 })
    const [first, second] = h.decorations
    h.blocks.apply({ changed: [placed(1, 2, { outcome: { endedAt: 1200, exitCode: 4 } })], oldest: 1 })
    expect(first!.isDisposed).toBe(true)
    expect(h.markers[0]!.isDisposed).toBe(true)
    expect(h.decorations[2]!.render().dataset.state).toBe('error')
    expect(h.shownRows()).toEqual([6, 2])
    h.blocks.apply({ changed: [{ sequence: 2, startedAt: 1000, outcome: { endedAt: 1100 } }], oldest: 1 })
    expect(second!.isDisposed).toBe(true)
    expect(h.shownRows()).toEqual([2])
  })

  it('drops blocks below the oldest sequence still kept, including changed ones', () => {
    const h = screen()
    h.blocks.apply({ changed: [placed(1, 0), placed(2, 4), placed(3, 8)], oldest: 1 })
    h.blocks.apply({ changed: [placed(2, 4, { outcome: { endedAt: 1100, exitCode: 0 } }), placed(4, 12)], oldest: 3 })
    expect(h.shownRows()).toEqual([8, 12])
  })

  it('leaves the alternate screen unmarked, and rows past the buffer or refused decorations unmarked', () => {
    const h = screen()
    h.buffer.type = 'alternate'
    h.blocks.apply({ changed: [placed(1, 0)], oldest: 1 })
    expect(h.markers).toEqual([])
    h.buffer.type = 'normal'
    h.blocks.apply({ changed: [placed(2, 24)], oldest: 1 })
    expect(h.markers).toEqual([])
    h.refuse(true)
    h.blocks.apply({ changed: [placed(3, 5)], oldest: 1 })
    expect(h.markers.map(marker => marker.isDisposed)).toEqual([true])
    expect(h.shownRows()).toEqual([])
  })

  it('steps between block prompts around the top row of the viewport', () => {
    const h = screen()
    h.buffer.baseY = 100
    h.buffer.length = 124
    h.buffer.viewportY = 100
    h.blocks.apply({ changed: [placed(1, 20), placed(2, 60), placed(3, 110)], oldest: 1 })
    expect(h.blocks.step('previous')).toBe(true)
    expect(h.scrollToLine).toHaveBeenLastCalledWith(60)
    // At the bottom the viewport cannot move further down.
    expect(h.blocks.step('next')).toBe(false)
    h.buffer.viewportY = 60
    expect(h.blocks.step('previous')).toBe(true)
    expect(h.scrollToLine).toHaveBeenLastCalledWith(20)
    expect(h.blocks.step('next')).toBe(true)
    expect(h.scrollToLine).toHaveBeenLastCalledWith(110)
    h.buffer.viewportY = 20
    expect(h.blocks.step('previous')).toBe(false)
    // A mark xterm dropped with its row is skipped.
    h.markers[1]!.dispose()
    expect(h.blocks.step('next')).toBe(true)
    expect(h.scrollToLine).toHaveBeenLastCalledWith(110)
    h.buffer.type = 'alternate'
    expect(h.blocks.step('previous')).toBe(false)
    expect(h.scrollToLine).toHaveBeenCalledTimes(4)
  })

  it('clears every mark on reset and ignores frames once disposed', () => {
    const h = screen()
    h.blocks.apply({ changed: [placed(1, 0), placed(2, 3)], oldest: 1 })
    h.blocks.reset()
    expect(h.shownRows()).toEqual([])
    expect(h.markers.every(marker => marker.isDisposed)).toBe(true)
    h.blocks.apply({ changed: [placed(3, 5)], oldest: 1 })
    h.blocks.dispose()
    expect(h.shownRows()).toEqual([])
    h.blocks.apply({ changed: [placed(4, 6)], oldest: 1 })
    expect(h.markers).toHaveLength(3)
    expect(h.blocks.step('previous')).toBe(false)
  })
})
