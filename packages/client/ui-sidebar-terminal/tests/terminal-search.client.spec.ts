/** Failures the terminal search reports as no result, and the ones it leaves visible. */
import { describe, expect, it, vi } from 'vitest'
import { EMPTY_SEARCH, searchTerminal } from '../src/client/terminal-search.ts'

function screen(failure: Error) {
  const addon = {
    findNext: vi.fn((): boolean => { throw failure }),
    findPrevious: vi.fn((): boolean => { throw failure }),
    clearDecorations: vi.fn(),
  }
  return { addon, terminal: { clearSelection: vi.fn() } }
}

describe('searchTerminal', () => {
  it('reads a term that does not compile as no result', () => {
    const { addon, terminal } = screen(new SyntaxError('Invalid regular expression'))
    expect(searchTerminal(addon, terminal, { ...EMPTY_SEARCH, term: '(', regex: true }, 'previous', false)).toBe(false)
    expect(addon.clearDecorations).toHaveBeenCalledOnce()
    expect(terminal.clearSelection).toHaveBeenCalledOnce()
  })

  it('leaves any other addon failure visible', () => {
    const failure = new Error('The addon failed')
    const { addon, terminal } = screen(failure)
    expect(() => searchTerminal(addon, terminal, { ...EMPTY_SEARCH, term: 'abc' }, 'next', true)).toThrow(failure)
    expect(addon.clearDecorations).not.toHaveBeenCalled()
    expect(terminal.clearSelection).not.toHaveBeenCalled()
  })
})
