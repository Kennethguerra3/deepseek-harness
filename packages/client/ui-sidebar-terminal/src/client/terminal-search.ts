/** The search a person types over the terminal output, and how it runs on xterm's search addon. */
import type { Terminal } from '@xterm/xterm'
import type { SearchAddon } from '@xterm/addon-search'
import { SEARCH_DECORATIONS } from './terminal-theme.ts'

/** The text and options of a terminal search. */
export interface TerminalSearchQuery {
  readonly term: string
  readonly caseSensitive: boolean
  /** Read `term` as a JavaScript regular expression. */
  readonly regex: boolean
}

/** Where the current match stands among the matches. */
export interface TerminalSearchResults {
  /** Zero-based position of the current match, or `-1` when none is selected. */
  readonly index: number
  /** Matches found, at most `SEARCH_LIMIT`. */
  readonly count: number
}

/** Direction of a step through the matches. */
export type TerminalSearchDirection = 'next' | 'previous'

/** Matches highlighted and counted at most; a count at the limit reads as the limit followed by a plus sign. */
export const SEARCH_LIMIT = 1000

/** A search that has not started. */
export const EMPTY_SEARCH: TerminalSearchQuery = { term: '', caseSensitive: false, regex: false }

/** The results an expression that does not compile shows. */
export const NO_RESULTS: TerminalSearchResults = { index: -1, count: 0 }

/**
 * Select the next or previous match and highlight every match. The addon compiles a regular expression term without
 * catching its error, and an unfinished expression is a normal state while a person types one, so a term that does not
 * compile clears the highlights and selection and reads as no results. Clearing also forgets the addon's last term, so
 * its refresh after new output does not search the stale term again.
 * @param addon - the screen's search addon.
 * @param terminal - the screen's emulator.
 * @param query - term and options.
 * @param direction - step forward or backward from the current match.
 * @param incremental - keep the current match while it still matches, as typing does.
 * @returns `false` when the term does not compile.
 * @throws any addon failure other than a term that does not compile.
 */
export function searchTerminal(
  addon: Pick<SearchAddon, 'findNext' | 'findPrevious' | 'clearDecorations'>, terminal: Pick<Terminal, 'clearSelection'>,
  query: TerminalSearchQuery, direction: TerminalSearchDirection, incremental: boolean,
): boolean {
  const options = { caseSensitive: query.caseSensitive, regex: query.regex, incremental, decorations: SEARCH_DECORATIONS }
  try {
    if (direction === 'next') addon.findNext(query.term, options)
    else addon.findPrevious(query.term, options)
    return true
  } catch (error) {
    // Only a term that does not compile counts as no result; any other addon failure stays visible.
    if (!(error instanceof SyntaxError)) throw error
    addon.clearDecorations()
    terminal.clearSelection()
    return false
  }
}
