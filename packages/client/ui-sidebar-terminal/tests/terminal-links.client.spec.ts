// @vitest-environment jsdom
/** File paths and web addresses in terminal output, and the buffer cells a link covers. */
import { describe, expect, it, vi } from 'vitest'
import type { ILink } from '@xterm/xterm'
import {
  fileLinkProvider, findFileLinks, followsLink, isWebAddress, logicalLine,
  type TerminalLinkBuffer, type TerminalLinkRow,
} from '../src/client/terminal-links.ts'

describe('findFileLinks', () => {
  it.each([
    ['src/x.ts:12:5 - error TS2322', { index: 0, length: 13, path: 'src/x.ts', line: 12 }],
    ['src/x.ts(3,5): error TS2322', { index: 0, length: 13, path: 'src/x.ts', line: 3 }],
    ['src/x.ts(3, 5): error', { index: 0, length: 14, path: 'src/x.ts', line: 3 }],
    ['src/x.ts(4)', { index: 0, length: 11, path: 'src/x.ts', line: 4 }],
    ['    at run (/home/me/app/index.js:3:5)', { index: 12, length: 25, path: '/home/me/app/index.js', line: 3 }],
    ['C:\\proj\\Program.cs(10,5): error CS0103', { index: 0, length: 24, path: 'C:\\proj\\Program.cs', line: 10 }],
    ['C:/Users/me', { index: 0, length: 11, path: 'C:/Users/me' }],
    ['cat /etc/hosts', { index: 4, length: 10, path: '/etc/hosts' }],
    ['ls /notes.md', { index: 3, length: 9, path: '/notes.md' }],
    ['./build.sh', { index: 0, length: 10, path: './build.sh' }],
    ['--> ../lib/main.rs:7', { index: 4, length: 16, path: '../lib/main.rs', line: 7 }],
    ['File "src/app.py", line 3', { index: 6, length: 10, path: 'src/app.py' }],
    ['--config=conf/app.json,next', { index: 9, length: 13, path: 'conf/app.json' }],
    ['see src/index.ts.', { index: 4, length: 12, path: 'src/index.ts' }],
    ['see src/index.ts...', { index: 4, length: 12, path: 'src/index.ts' }],
    ['src/x.ts:12.', { index: 0, length: 11, path: 'src/x.ts', line: 12 }],
    ['src/x.ts:12abc', { index: 0, length: 8, path: 'src/x.ts' }],
    ['src/x.ts:0', { index: 0, length: 10, path: 'src/x.ts' }],
    ['src/x.ts:3:0', { index: 0, length: 12, path: 'src/x.ts', line: 3 }],
    ['docs/ファイル.md', { index: 0, length: 12, path: 'docs/ファイル.md' }],
    ['node_modules/@xterm/xterm/lib/xterm.js:1:2', { index: 0, length: 42, path: 'node_modules/@xterm/xterm/lib/xterm.js', line: 1 }],
  ])('links %j', (text, link) => {
    expect(findFileLinks(text)).toEqual([link])
  })

  it.each([
    'https://example.com/src/index.ts',
    'file:///home/me/notes.md',
    'version 1.2.3 released',
    'v1.2.3/CHANGELOG',
    'about 1/2.5 of them',
    '~/projects/app.ts',
    '/tmp',
    'dir /s /b',
    'index.ts',
    'src/bin',
    '/usr/lib/',
    'git@github.com:org/repo.git',
    'key:/etc/hosts',
  ])('leaves %j plain', (text) => {
    expect(findFileLinks(text)).toEqual([])
  })

  it('does not link a path with spaces as one path', () => {
    expect(findFileLinks('open My Documents/report.md')).toEqual([{ index: 8, length: 19, path: 'Documents/report.md' }])
  })

  it('finds every path of a line in order', () => {
    expect(findFileLinks('a/b.ts:1 and "c/d.css" (e/f.md:2:3)')).toEqual([
      { index: 0, length: 8, path: 'a/b.ts', line: 1 },
      { index: 14, length: 7, path: 'c/d.css' },
      { index: 24, length: 10, path: 'e/f.md', line: 2 },
    ])
  })
})

it.each([
  ['http://localhost:3000/path', true],
  ['https://example.com', true],
  ['ftp://example.com/file', false],
  ['javascript:alert(1)', false],
  ['not an address', false],
])('accepts only web addresses: %s', (uri, accepted) => {
  expect(isWebAddress(uri)).toBe(accepted)
})

it('follows a link with Command on Apple devices and Control elsewhere', () => {
  expect(followsLink({ ctrlKey: false, metaKey: true }, true)).toBe(true)
  expect(followsLink({ ctrlKey: true, metaKey: false }, true)).toBe(false)
  expect(followsLink({ ctrlKey: true, metaKey: false }, false)).toBe(true)
  expect(followsLink({ ctrlKey: false, metaKey: true }, false)).toBe(false)
})

/** A buffer row: `\0` writes an empty cell, a CJK character fills two cells, and cells past the text read as missing. */
function row(text: string, wrapped = false, cols = text.length + 4): TerminalLinkRow {
  const cells: { chars: string; width: number }[] = []
  for (const char of text) {
    if (char === '\0') cells.push({ chars: '', width: 1 })
    else if (/\p{Script=Han}/u.test(char)) cells.push({ chars: char, width: 2 }, { chars: '', width: 0 })
    else cells.push({ chars: char, width: 1 })
  }
  return {
    isWrapped: wrapped, length: cols,
    getCell: (x: number) => {
      const cell = cells[x]
      return cell === undefined ? undefined : { getChars: () => cell.chars, getWidth: () => cell.width }
    },
  }
}
function buffer(...rows: TerminalLinkRow[]): TerminalLinkBuffer {
  return {
    getLine: (y: number) => rows[y],
    getNullCell: () => ({ getChars: () => '', getWidth: () => 1 }),
  }
}

describe('logicalLine', () => {
  it('trims empty cells after the text and reads empty cells inside it as spaces', () => {
    expect(logicalLine(buffer(row('a\0b\0\0')), 0).text).toBe('a b')
    expect(logicalLine(buffer(row('')), 0)).toEqual({ text: '', cells: [] })
    expect(logicalLine(buffer(), 3)).toEqual({ text: '', cells: [] })
  })

  it('joins the wrapped rows around a row and stops at the next logical line', () => {
    const rows = buffer(row('before'), row('src/a', false, 5), row('/b.ts', true, 5), row(':3', true, 5), row('after'))
    for (const y of [1, 2, 3]) expect(logicalLine(rows, y).text).toBe('src/a/b.ts:3')
    expect(logicalLine(rows, 0).text).toBe('before')
    expect(logicalLine(rows, 4).text).toBe('after')
    expect(logicalLine(rows, 3).cells.slice(4, 6)).toEqual([{ x: 4, y: 1, width: 1 }, { x: 0, y: 2, width: 1 }])
  })

  it('maps wide characters to both of their cells', () => {
    const line = logicalLine(buffer(row('汉/字.md')), 0)
    expect(line.text).toBe('汉/字.md')
    expect(line.cells.slice(0, 3)).toEqual([{ x: 0, y: 0, width: 2 }, { x: 2, y: 0, width: 1 }, { x: 3, y: 0, width: 2 }])
  })

  it('stops joining wrapped rows once the line is long enough', () => {
    const rows = buffer(row('x'.repeat(100)), ...Array.from({ length: 30 }, () => row('x'.repeat(100), true)))
    expect(logicalLine(rows, 0).text).toHaveLength(2100)
  })
})

describe('fileLinkProvider', () => {
  function provide(rows: TerminalLinkBuffer, y: number, follows = vi.fn((_event: MouseEvent) => true)) {
    const open = vi.fn(), hover = vi.fn(), leave = vi.fn()
    const provider = fileLinkProvider({ buffer: { active: rows } }, { follows, open, hover, leave })
    let links: ILink[] | undefined
    provider.provideLinks(y, (provided) => { links = provided })
    return { links: links!, open, hover, leave, follows }
  }

  it('links paths across wrapped rows with one-based inclusive ranges', () => {
    const h = provide(buffer(row('err src/a', false, 9), row('/b.ts:3 x', true, 9)), 2)
    expect(h.links).toHaveLength(1)
    const [link] = h.links
    expect(link!.text).toBe('src/a/b.ts:3')
    expect(link!.range).toEqual({ start: { x: 5, y: 1 }, end: { x: 7, y: 2 } })
    expect(link).toMatchObject({ hover: h.hover, leave: h.leave })
    const click = new MouseEvent('click')
    link!.activate(click, link!.text)
    expect(h.follows).toHaveBeenCalledWith(click)
    expect(h.open).toHaveBeenCalledExactlyOnceWith('src/a/b.ts', 3)
  })

  it('covers both cells of a wide final character and ignores clicks without the modifier', () => {
    const h = provide(buffer(row('/srv/文档 /a')), 1, vi.fn(() => false))
    expect(h.links.map(link => [link.text, link.range])).toEqual([
      ['/srv/文档', { start: { x: 1, y: 1 }, end: { x: 9, y: 1 } }],
    ])
    h.links[0]!.activate(new MouseEvent('click'), h.links[0]!.text)
    expect(h.open).not.toHaveBeenCalled()
  })

  it('opens a path without a line when the output names none', () => {
    const h = provide(buffer(row('/etc/hosts')), 1)
    h.links[0]!.activate(new MouseEvent('click'), '/etc/hosts')
    expect(h.open).toHaveBeenCalledExactlyOnceWith('/etc/hosts', undefined)
    expect(provide(buffer(), 4).links).toEqual([])
  })
})
