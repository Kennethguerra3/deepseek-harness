/** The find bar floating over the terminal screen. */
import { useCallback, type ChangeEvent, type FocusEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import clsx from 'clsx'
import {
  Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular, Input, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import { SEARCH_LIMIT, type TerminalSearchQuery, type TerminalSearchResults } from './terminal-search.ts'
import css from './terminal.module.css'

/** The search the screen runs, its results, and localized copy. */
export interface TerminalSearchProps extends PropsLocale<'sidebarTerminal'> {
  readonly query: TerminalSearchQuery
  /** Results of the last search; `undefined` until the addon reports any, and while a regular expression awaits Enter. */
  readonly results: TerminalSearchResults | undefined
  /** Float below the hand-back action, which holds the same corner. */
  readonly belowHandBack: boolean
  /** The search field, which the find shortcut focuses again while the bar is open. */
  readonly field: Ref<HTMLInputElement>
  /** The person changed the term or an option. */
  readonly onChange: (query: TerminalSearchQuery) => void
  readonly onNext: () => void
  readonly onPrevious: () => void
  /** Close the bar and return focus to the terminal. */
  readonly onClose: () => void
}

/**
 * Show the search field, the match count, and the case, regular-expression, step and close controls. Enter steps to
 * the next match, Shift+Enter to the previous one, and Escape closes the bar. A regular expression not yet run shows
 * that Enter searches. The step controls stay enabled with no matches, because a disabled button would drop keyboard
 * focus.
 * @param props - the query, its results, the screen's search actions, and translated copy.
 * @returns the bar in the top-right corner of the screen.
 */
export function TerminalSearch({
  query, results, belowHandBack, field, onChange, onNext, onPrevious, onClose, t,
}: TerminalSearchProps): ReactNode {
  const changeTerm = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...query, term: event.currentTarget.value })
  }, [query, onChange])
  const toggleCase = useCallback(() => { onChange({ ...query, caseSensitive: !query.caseSensitive }) }, [query, onChange])
  const toggleRegex = useCallback(() => { onChange({ ...query, regex: !query.regex }) }, [query, onChange])
  const selectTerm = useCallback((event: FocusEvent<HTMLInputElement>) => { event.currentTarget.select() }, [])
  const keyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) onPrevious()
      else onNext()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }, [onNext, onPrevious, onClose])
  let count: string | undefined
  if (query.term !== '' && results === undefined && query.regex) count = t('search.pending')
  else if (query.term !== '' && results?.count === 0) count = t('search.noResults')
  else if (query.term !== '' && results !== undefined) {
    const current = results.index < 0 ? '?' : String(results.index + 1)
    const total = results.count < SEARCH_LIMIT ? String(results.count) : `${SEARCH_LIMIT}+`
    count = t('search.count', { current, total })
  }
  return <div className={clsx(css.search, belowHandBack && css.searchBelowHandBack)}>
    <div className={css.searchPanel} role="search" aria-label={t('search.title')}>
      <Input ref={field} className={css.searchField as string} type="text" value={query.term} autoFocus spellCheck={false}
        autoComplete="off" aria-label={t('search.title')} placeholder={t('search.placeholder')}
        onChange={changeTerm} onFocus={selectTerm} onKeyDown={keyDown} />
      {count !== undefined && <span className={css.searchCount} aria-live="polite">{count}</span>}
      <Tooltip label={t('search.matchCase')} side="bottom" delayMs={500} portal>
        <Button variant="ghost" size="sm" className={css.searchToggle} aria-label={t('search.matchCase')}
          aria-pressed={query.caseSensitive} onClick={toggleCase}>{t('search.matchCaseGlyph')}</Button>
      </Tooltip>
      <Tooltip label={t('search.regex')} side="bottom" delayMs={500} portal>
        <Button variant="ghost" size="sm" className={css.searchToggle} aria-label={t('search.regex')}
          aria-pressed={query.regex} onClick={toggleRegex}>{t('search.regexGlyph')}</Button>
      </Tooltip>
      <Tooltip label={t('search.previous')} side="bottom" delayMs={500} portal>
        <Button variant="ghost" size="sm" className={css.searchButton} aria-label={t('search.previous')}
          icon={<IconChevronUpOutlineRegular />} onClick={onPrevious} />
      </Tooltip>
      <Tooltip label={t('search.next')} side="bottom" delayMs={500} portal>
        <Button variant="ghost" size="sm" className={css.searchButton} aria-label={t('search.next')}
          icon={<IconChevronDownOutlineRegular />} onClick={onNext} />
      </Tooltip>
      <Tooltip label={t('search.close')} side="bottom" delayMs={500} portal>
        <Button variant="ghost" size="sm" className={css.searchButton} aria-label={t('search.close')}
          icon={<IconCloseOutlineRegular />} onClick={onClose} />
      </Tooltip>
    </div>
  </div>
}
