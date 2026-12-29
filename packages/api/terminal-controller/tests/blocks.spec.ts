/** Command blocks from OSC 133 and OSC 7 marks over a real headless emulator. */
import { createRequire } from 'node:module'
import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalBlockTracker, type TerminalBlockLimits } from '../src/blocks.ts'
import type { TerminalBlock } from '../src/types.ts'

const { SerializeAddon } = createRequire(import.meta.url)('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize')

const osc = (body: string): string => `\x1b]${body}\x07`
const A = osc('133;A')
const B = osc('133;B')
const C = osc('133;C')
const D = (code?: string): string => osc(code === undefined ? '133;D' : `133;D;${code}`)
/** One prompt, typed command, output ending in a newline, and exit mark. */
const run = (command: string, output: string, code = '0'): string => `${A}$ ${B}${command}\r\n${C}${output}${D(code)}`

const terminals: Terminal[] = []
afterEach(() => {
  for (const terminal of terminals.splice(0)) terminal.dispose()
  vi.useRealTimers()
})

function setup(limits: Partial<TerminalBlockLimits> = {}, size: { cols?: number; rows?: number; scrollback?: number } = {}) {
  const screen = new Terminal({ cols: size.cols ?? 40, rows: size.rows ?? 10, scrollback: size.scrollback ?? 100, allowProposedApi: true })
  terminals.push(screen)
  const tracker = new TerminalBlockTracker(screen, { maxBlocks: 10, maxCommandBytes: 100, ...limits })
  const write = (data: string): Promise<void> => new Promise((resolve) => { screen.write(data, resolve) })
  return { screen, tracker, write }
}

function rowText(screen: Terminal, row: number | undefined): string | undefined {
  return row === undefined ? undefined : screen.buffer.normal.getLine(row)?.translateToString(true)
}

describe('TerminalBlockTracker marks', () => {
  it('tracks a full cycle with its command, exit codes, times and rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1000)
    const { tracker, write } = setup()
    await write(`${A}$ ${B}echo hi\r\n`)
    expect(tracker.takeUpdate()).toBeUndefined()
    vi.setSystemTime(2000)
    await write(`${C}hi\r\n`)
    expect(tracker.takeUpdate()).toEqual({
      changed: [{ sequence: 1, startedAt: 2000, command: { text: 'echo hi', truncated: false }, position: { prompt: 0, output: 1 } }],
      oldest: 1,
    })
    vi.setSystemTime(3500)
    await write(`${D('0')}${A}$ `)
    expect(tracker.takeUpdate()).toEqual({
      changed: [{ sequence: 1, startedAt: 2000, command: { text: 'echo hi', truncated: false }, outcome: { endedAt: 3500, exitCode: 0 }, position: { prompt: 0, output: 1, end: 2 } }],
      oldest: 1,
    })
    expect(tracker.takeUpdate()).toBeUndefined()
    await write(`${B}false\r\n${C}${D('1')}${run('kill', '', '-15')}${A}$ ${B}true\r\n${C}${D()}`)
    const outcomes = tracker.snapshot().changed.map(block => block.outcome)
    expect(outcomes).toEqual([
      { endedAt: 3500, exitCode: 0 },
      { endedAt: 3500, exitCode: 1 },
      { endedAt: 3500, exitCode: -15 },
      { endedAt: 3500 },
    ])
  })

  it('creates no block for an empty command line and ignores orphan, duplicate and unknown marks', async () => {
    const { tracker, write } = setup()
    await write(`${C}${D('3')}${A}$ ${B}\r\n${A}$ ${B}\r\n${osc('133;P;k=i')}`)
    expect(tracker.takeUpdate()).toBeUndefined()
    expect(tracker.snapshot()).toEqual({ changed: [], oldest: 1 })
    await write(`${run('ls', 'a\r\n')}${D('0')}${A}${D('0')}${A}$ ${B}${B}pwd\r\n${C}${C}/x\r\n${D('0')}`)
    const blocks = tracker.snapshot().changed
    expect(blocks.map(block => [block.sequence, block.command?.text, block.outcome?.exitCode])).toEqual([[1, 'ls', 0], [2, 'pwd', 0]])
    expect(blocks[1]?.position).toEqual({ prompt: 4, output: 5, end: 6 })
  })

  it('closes a running block without an exit code when the next prompt starts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(40)
    const { tracker, write } = setup()
    await write(`${A}$ ${B}sleep 9\r\n${C}^C\r\n${A}$ `)
    expect(tracker.snapshot().changed).toEqual([expect.objectContaining({
      sequence: 1, outcome: { endedAt: 40 }, position: { prompt: 0, output: 1, end: 2 },
    })])
  })

  it('ignores unknown kinds and exit codes that are not small integers', async () => {
    const { tracker, write } = setup()
    await write(`${osc('133;AB')}${osc(`133;${'x'.repeat(70)}`)}${osc('133;')}${C}`)
    expect(tracker.snapshot().changed).toEqual([])
    await write(`${run('a', '', 'abc')}${run('b', '', '12345678901')}${run('c', '', '')}${run('d', '', `1${'0'.repeat(5000)}`)}`)
    expect(tracker.snapshot().changed.map(block => block.outcome?.exitCode)).toEqual([undefined, undefined, undefined, undefined])
  })

  it('reads the marks of shells that append long parameters', async () => {
    const { tracker, write } = setup()
    const extra = `cmdline_url=${'a%20'.repeat(1000)}`
    await write(`${osc('133;A;click_events=1')}$ ${osc('133;B;x=1')}make\r\n${osc(`133;C;${extra}`)}${osc(`133;D;-1234567890;${extra}`)}`)
    expect(tracker.snapshot().changed).toHaveLength(1)
    expect(tracker.snapshot().changed[0]).toMatchObject({ command: { text: 'make', truncated: false }, outcome: { exitCode: -1_234_567_890 } })
  })

  it('drops marks written on the alternate buffer and sends nothing again when it closes', async () => {
    const { tracker, write } = setup()
    await write(`${A}$ ${B}vim\r\n${C}`)
    tracker.takeUpdate()
    await write(`\x1b[?1049h${A}${B}${C}${D('0')}${osc('7;file:///alt')}`)
    expect(tracker.takeUpdate()).toBeUndefined()
    await write('\x1b[?1049l')
    expect(tracker.takeUpdate()).toBeUndefined()
    await write(`${D('0')}${A}$ \x1b[?1049h${B}\x1b[?1049l${B}ls\r\n\x1b[?1049h${C}\x1b[?1049l${C}`)
    const blocks = tracker.snapshot().changed
    expect(blocks.map(block => [block.sequence, block.command?.text, block.cwd])).toEqual([[1, 'vim', undefined], [2, 'ls', undefined]])
  })

  it('holds changes made before the alternate buffer opened until it closes, with their rows as they are then', async () => {
    const { screen, tracker, write } = setup({}, { cols: 40 })
    await write(`${'x'.repeat(30)}\r\n${A}$ ${B}vim\r\n${C}\x1b[?1049h`)
    expect(tracker.takeUpdate()).toBeUndefined()
    // The normal buffer reflows under the full-screen program, so rows taken before the resize would be stale.
    screen.resize(20, 10)
    await write('\x1b[?1049l')
    const changed = tracker.takeUpdate()?.changed
    expect(changed).toHaveLength(1)
    expect(changed?.[0]?.position?.prompt).toBe(2)
    expect(rowText(screen, 2)).toBe('$ vim')
    expect(tracker.takeUpdate()).toBeUndefined()
  })

  it.each([
    { name: 'leaving it open', cycle: '\x1b[?1049l\x1b[?1049h' },
    { name: 'leaving it closed', cycle: '\x1b[?1049h\x1b[?1049l' },
  ])('sends each change once however often a program toggles the alternate buffer, $name', async ({ cycle }) => {
    const { tracker, write } = setup()
    await write(Array.from({ length: 10 }, (_, index) => run(`cmd ${index}`, '')).join(''))
    await write('\x1b[?1049h')
    expect(tracker.takeUpdate()).toBeUndefined()
    const sent: number[] = []
    for (let index = 0; index < 20; index++) {
      await write(cycle)
      sent.push(...tracker.takeUpdate()?.changed.map(block => block.sequence) ?? [])
    }
    await write('\x1b[?1049l')
    sent.push(...tracker.takeUpdate()?.changed.map(block => block.sequence) ?? [])
    expect(sent).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('sends the placed blocks of a snapshot taken over the alternate buffer once it closes', async () => {
    const { tracker, write } = setup({}, { rows: 4, scrollback: 0 })
    await write(`${run('a', '')}${'\r\n'.repeat(6)}${run('b', '')}`)
    tracker.takeUpdate()
    await write('\x1b[?1049h')
    expect(tracker.snapshot().changed.map(block => block.sequence)).toEqual([1, 2])
    expect(tracker.takeUpdate()).toBeUndefined()
    await write('\x1b[?1049l')
    expect(tracker.takeUpdate()?.changed.map(block => block.sequence)).toEqual([2])
    expect(tracker.takeUpdate()).toBeUndefined()
  })

  it('keeps the last valid OSC 7 directory and normalizes Windows drive paths', async () => {
    const { tracker, write } = setup()
    await write(`${osc('7;file://host/home/me%20x')}${run('a', '')}${osc('7;file:///C:/Program%20Files')}${run('b', '')}`)
    const ignored = [osc('7;http://host/x'), osc('7;file://host'), osc('7;file:///bad%E0%A4%A'), osc(`7;file:///${'a'.repeat(1020)}`)]
    await write(`${ignored.join('')}${run('c', '')}`)
    expect(tracker.snapshot().changed.map(block => block.cwd)).toEqual(['/home/me x', 'C:/Program Files', 'C:/Program Files'])
    const longest = `/${'a'.repeat(1016)}`
    await write(`${osc(`7;file://${longest}`)}${run('d', '')}`)
    expect(tracker.snapshot().changed.at(-1)?.cwd).toBe(longest)
  })

  it('evicts the oldest blocks and raises the oldest sequence', async () => {
    const one = setup({ maxBlocks: 1 })
    await one.write(`${run('a', '')}${run('b', '')}`)
    expect(one.tracker.takeUpdate()).toEqual({ changed: [expect.objectContaining({ sequence: 2 })], oldest: 2 })
    expect(one.tracker.text(1, 'command', 100)).toBeUndefined()
    const two = setup({ maxBlocks: 2 })
    await two.write(`${run('a', '')}${run('b', '')}${run('c', '')}`)
    const snapshot = two.tracker.snapshot()
    expect(snapshot.oldest).toBe(2)
    expect(snapshot.changed.map(block => block.sequence)).toEqual([2, 3])
  })

  it('keeps the start of a long command on a grapheme boundary', async () => {
    const cut = setup({ maxCommandBytes: 7 })
    await cut.write(`${A}$ ${B}终端终端\r\n${C}`)
    expect(cut.tracker.snapshot().changed[0]?.command).toEqual({ text: '终端', truncated: true })
    const exact = setup({ maxCommandBytes: 6 })
    await exact.write(`${A}$ ${B}终端\r\n${C}`)
    expect(exact.tracker.snapshot().changed[0]?.command).toEqual({ text: '终端', truncated: false })
  })

  it.each([
    { fill: 'x', text: 'x'.repeat(100), segmented: [102] },
    { fill: ' ', text: '', segmented: [] },
  ])('reads and segments a bounded part of a screen full of "$fill" however often a program repeats marks', async ({ fill, text, segmented }) => {
    const { screen, tracker, write } = setup({ maxCommandBytes: 100 }, { cols: 40, rows: 50 })
    await write(fill.repeat(40 * 50))
    const read = vi.spyOn(screen.buffer.active, 'getLine')
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    try {
      const cycles = 20
      await write(`${A}\x1b[H${B}\x1b[999;999H${C}`.repeat(cycles))
      expect(tracker.snapshot().changed.at(-1)).toMatchObject({ sequence: cycles, command: { text, truncated: true } })
      // Four cells per byte are 10 rows of 40, plus the rows the range starts and ends in; the other 38 are never read.
      expect(read).toHaveBeenCalledTimes(12 * cycles)
      expect(segment.mock.calls.map(([input]) => input.length)).toEqual(Array.from({ length: cycles }, () => segmented).flat())
    } finally {
      segment.mockRestore()
    }
  })

  it('omits the command without an input mark and loses rows erased before the command starts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(70)
    const { tracker, write } = setup()
    await write(`${A}$ ls\r\n${C}${D('0')}`)
    expect(tracker.snapshot().changed[0]).toEqual(expect.objectContaining({ sequence: 1, position: { prompt: 0, output: 1, end: 1 } }))
    expect(tracker.snapshot().changed[0]?.command).toBeUndefined()
    await write(`${A}line one\r\n${B}cmd\x1b[2;1H\x1b[J\r\n${C}`)
    expect(tracker.snapshot().changed[1]).toEqual({ sequence: 2, startedAt: 70 })
    await write(`${D('0')}${A}top\r\n${B}clear\x1b[1J\r\n${C}${D('0')}`)
    const cleared = tracker.snapshot().changed[2]
    expect(cleared?.command).toEqual({ text: '', truncated: false })
    expect(cleared?.position).toBeUndefined()
  })

  it('loses rows trimmed from scrollback while the command text stays readable', async () => {
    const { tracker, write } = setup({}, { rows: 4, scrollback: 2 })
    await write(run('first', 'out\r\n'))
    tracker.takeUpdate()
    await write(Array.from({ length: 10 }, (_, index) => `line ${index}\r\n`).join(''))
    expect(tracker.takeUpdate()?.changed.map(block => block.position)).toEqual([undefined])
    expect(tracker.text(1, 'output', 100)).toBeUndefined()
    expect(tracker.text(1, 'command', 100)).toMatchObject({ text: 'first' })
  })

  it('drops the rows of blocks under a cleared screen or a prompt drawn above them', async () => {
    const cleared = setup()
    await cleared.write(run('one', 'x\r\n'))
    cleared.tracker.takeUpdate()
    await cleared.write(`\x1b[2J\x1b[3J\x1b[H${A}$ `)
    expect(cleared.tracker.takeUpdate()?.changed.map(block => block.position)).toEqual([undefined])

    const homed = setup()
    await homed.write(`${run('one', 'x\r\n')}${run('two', 'y\r\n')}`)
    homed.tracker.takeUpdate()
    await homed.write(`\x1b[H${A}`)
    expect(homed.tracker.takeUpdate()?.changed.map(block => block.position)).toEqual([undefined, undefined])

    const above = setup()
    await above.write(`${A}$ ${B}seq\r\n${C}1\r\n2\r\n3\r\n${D('0')}`)
    above.tracker.takeUpdate()
    await above.write(`\x1b[3;1H${A}`)
    expect(above.tracker.takeUpdate()?.changed.map(block => block.position)).toEqual([undefined])
  })

  it('drops the rows of a command that ends above its output', async () => {
    const { tracker, write } = setup()
    await write(`${A}$ ${B}tput\r\n${C}x\r\n\x1b[1;1H${D('0')}`)
    expect(tracker.snapshot().changed.map(block => [block.outcome?.exitCode, block.position])).toEqual([[0, undefined]])
    await write(`${A}$ ${B}x\r\n${C}\x1b[2J${D('2')}`)
    expect(tracker.snapshot().changed.map(block => [block.outcome?.exitCode, block.position])).toEqual([[0, undefined], [2, undefined]])
  })

  it('finishes a running block without an exit code when the process ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10)
    const { tracker, write } = setup()
    tracker.processEnded()
    expect(tracker.takeUpdate()).toBeUndefined()
    await write(`${A}$ ${B}sleep 9\r\n${C}zz`)
    tracker.takeUpdate()
    vi.setSystemTime(20)
    tracker.processEnded()
    expect(tracker.takeUpdate()?.changed).toEqual([
      expect.objectContaining({ outcome: { endedAt: 20 }, position: { prompt: 0, output: 1, end: 1 } }),
    ])
    const alternate = setup()
    await alternate.write(`${A}$ ${B}vim\r\n${C}\x1b[?1049h`)
    alternate.tracker.processEnded()
    expect(alternate.tracker.takeUpdate()).toBeUndefined()
    expect(alternate.tracker.snapshot().changed).toEqual([
      expect.objectContaining({ outcome: { endedAt: 20 }, position: { prompt: 0, output: 1 } }),
    ])
  })
})

describe('TerminalBlockTracker text', () => {
  it('reads commands and outputs within the byte bound', async () => {
    const { tracker, write } = setup({ maxCommandBytes: 3 })
    await write(`${run('ls', 'one\r\ntwo\r\n')}${run('abcdef', '')}${A}$ ${B}top\r\n${C}line1\r\nline2`)
    expect(tracker.text(1, 'command', 100)).toEqual({ text: 'ls', totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false })
    expect(tracker.text(1, 'command', 1)).toEqual({ text: 's', totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: true })
    expect(tracker.text(2, 'command', 100)).toMatchObject({ text: 'abc', truncated: true })
    expect(tracker.text(1, 'output', 100)).toEqual({ text: 'one\ntwo', totalLines: 2, lineBegin: 0, lineEnd: 2, truncated: false })
    expect(tracker.text(1, 'output', 3)).toEqual({ text: 'two', totalLines: 2, lineBegin: 0, lineEnd: 1, truncated: true })
    expect(tracker.text(2, 'output', 100)).toEqual({ text: '', totalLines: 0, lineBegin: 0, lineEnd: 0, truncated: false })
    expect(tracker.text(3, 'output', 100)).toMatchObject({ text: 'line1\nline2' })
    expect(tracker.text(9, 'output', 100)).toBeUndefined()
  })

  it('has no command text without an input mark', async () => {
    const { tracker, write } = setup()
    await write(`${A}$ ls\r\n${C}`)
    expect(tracker.text(1, 'command', 100)).toBeUndefined()
    expect(tracker.text(1, 'output', 100)).toMatchObject({ text: '' })
  })
})

describe('TerminalBlockTracker lifetime', () => {
  it('stops observing marks and forgets blocks once disposed', async () => {
    const { tracker, write } = setup()
    await write(`${run('a', '')}${A}$ ${B}b`)
    tracker.dispose()
    expect(tracker.snapshot()).toEqual({ changed: [], oldest: 2 })
    expect(tracker.takeUpdate()).toBeUndefined()
    await write(`\r\n${C}${run('c', '')}`)
    expect(tracker.snapshot()).toEqual({ changed: [], oldest: 2 })
  })
})

describe('row equivalence through the serialized screen', () => {
  async function replay(screen: Terminal, size: { cols: number; rows: number; scrollback: number }): Promise<Terminal> {
    const serializer = new SerializeAddon()
    screen.loadAddon(serializer)
    const copy = new Terminal({ ...size, allowProposedApi: true })
    terminals.push(copy)
    await new Promise<void>((resolve) => { copy.write(serializer.serialize(), resolve) })
    return copy
  }

  function expectSameRows(screen: Terminal, copy: Terminal, blocks: readonly TerminalBlock[]): number {
    let checked = 0
    for (const block of blocks) {
      const position = block.position
      if (position === undefined) continue
      expect(rowText(copy, position.prompt)).toBe(`$ cmd ${block.sequence}`)
      if (block.outcome !== undefined) expect(rowText(copy, position.output)).toBe(`out ${block.sequence}`)
      for (const row of [position.prompt, position.output, position.end]) expect(rowText(copy, row)).toBe(rowText(screen, row))
      checked++
    }
    return checked
  }

  it.each([
    { name: 'history below the scrollback limit', commands: 3 },
    { name: 'scrollback trimmed', commands: 30 },
  ])('maps block rows to the same text after replay: $name', async ({ commands }) => {
    const size = { cols: 30, rows: 5, scrollback: 10 }
    const { screen, tracker, write } = setup({ maxBlocks: 50 }, size)
    for (let index = 1; index <= commands; index++) await write(run(`cmd ${index}`, `out ${index}\r\n`))
    await write(`${A}$ ${B}`)
    const copy = await replay(screen, size)
    const blocks = tracker.snapshot().changed
    expect(copy.buffer.normal.length).toBe(screen.buffer.normal.length)
    const placed = expectSameRows(screen, copy, blocks)
    expect(placed).toBeGreaterThan(0)
    expect(blocks.some(block => block.position === undefined)).toBe(commands > 3)
  })

  it('maps rows of the normal buffer while a full-screen program runs and after a clear', async () => {
    const size = { cols: 30, rows: 5, scrollback: 10 }
    const { screen, tracker, write } = setup({ maxBlocks: 50 }, size)
    for (let index = 1; index <= 12; index++) await write(run(`cmd ${index}`, `out ${index}\r\n`))
    await write(`${A}$ ${B}cmd 13\r\n${C}\x1b[?1049h\x1b[Hfull screen`)
    expect(expectSameRows(screen, await replay(screen, size), tracker.snapshot().changed)).toBeGreaterThan(0)
    await write(`\x1b[?1049l${D('0')}${A}$ ${B}clear\r\n${C}\x1b[H\x1b[2J\x1b[3J${D('0')}${run('cmd 15', 'out 15\r\n')}${A}$ `)
    const blocks = tracker.snapshot().changed
    expect(blocks.filter(block => block.position !== undefined).map(block => block.sequence)).toEqual([15])
    expect(expectSameRows(screen, await replay(screen, size), blocks)).toBe(1)
  })
})
