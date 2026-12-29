/** Sidebar terminal screen and connection recovery. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Button, IconPlusOutlineRegular, Toast, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TerminalViewState, TerminalView } from '@deepseek-ai/dsh-api-terminal-controller/client'
import type { TerminalBlock, TerminalBlockPart } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-browser/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
import type { TerminalInjected } from './face.ts'
import type {} from './locales.ts'
import '@xterm/xterm/css/xterm.css'
import css from './terminal.module.css'
import { TerminalTheme } from './terminal-theme.ts'
import { TerminalBlockMenu } from './TerminalBlockMenu.tsx'
import { TerminalHandBack } from './TerminalHandBack.tsx'
import { TerminalSearch } from './TerminalSearch.tsx'
import { blockLabel, TerminalBlocks, type TerminalBlockDirection, type TerminalBlockTarget } from './terminal-blocks.ts'
import { observeTerminalCursor } from './terminal-cursor.ts'
import { observeImeCommits } from './terminal-ime.ts'
import { fileLinkProvider, followsLink, isWebAddress } from './terminal-links.ts'
import {
  EMPTY_SEARCH, NO_RESULTS, SEARCH_LIMIT, searchTerminal,
  type TerminalSearchDirection, type TerminalSearchQuery, type TerminalSearchResults,
} from './terminal-search.ts'

/** Standard sidebar owner share plus terminal model and localized copy. */
export type TerminalBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sidebarTerminal'> & InjectFace<TerminalInjected>

/**
 * Render the retained terminal with the application theme. Links in its output open beside it: a web address in the
 * side browser, or in a new browser tab when no side browser is installed, and a file path in the side panel at the
 * line it names, a relative path read against the terminal's starting directory. A file path opens nothing while the
 * Session's execution host is unknown.
 * @param props - sidebar occurrence, model lookup, link targets, find shortcut seat and translated copy.
 * @returns the terminal screen and any pending or exceptional state.
 */
export function TerminalBody({
  useTabInfo, useTerminal, useTheme, view, sidebarBrowser, fileAddress, commandKey, registerFind, registerBlocks, isBlockKey, t,
}: TerminalBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const theme = useTheme(value => value)
  const model = view(tab.id)
  const state = useTerminal(tab.id)
  useEffect(() => model.mount(), [model])
  const openTerminalTab = useCallback(() => {
    tab.actions.openTab('terminal', { replaceTab: true })
  }, [tab.actions])
  const connectTerminal = useCallback(() => { model.connect() }, [model])
  const refreshTerminal = useCallback((): void => { void model.refresh() }, [model])
  const openUrl = useCallback((url: string): void => {
    if (sidebarBrowser()) tab.actions.openTab('browser', { params: { url } })
    else window.open(url, '_blank', 'noopener,noreferrer')
  }, [sidebarBrowser, tab.actions])
  const directory = state?.info?.cwd
  const openFile = useCallback((path: string, line: number | undefined): void => {
    const address = fileAddress(path, directory)
    if (address !== undefined) tab.actions.openResource(address, line === undefined ? undefined : { params: { line } })
  }, [fileAddress, directory, tab.actions])
  const registerTabFind = useCallback((open: () => void) => registerFind(tab.id, open), [registerFind, tab.id])
  const registerTabBlocks = useCallback((step: (direction: TerminalBlockDirection) => boolean) => registerBlocks(tab.id, step),
    [registerBlocks, tab.id])
  if (state === undefined) return null
  const newTerminal = <Button variant="primary" size={state.issue === 'missingTerminal' ? 'md' : 'sm'}
    icon={<span className={css.actionIcon} aria-hidden="true"><IconPlusOutlineRegular /></span>}
    onClick={openTerminalTab}>
    {t('new')}
  </Button>
  if (state.issue === 'missingTerminal') return <section className={css.root} data-sidebar-terminal>
    <div className={css.empty}>
      <svg width="36" height="36" viewBox="0 0 28 28" fill="none" aria-hidden="true">
        <rect x="3" y="5" width="22" height="19" rx="3" fill="#17191d" />
        <path d="m8 10 4 4-4 4M15 18h5" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <p className={css.emptyMessage} role="alert">{t('missingTerminal')}</p>
      {newTerminal}
    </div>
  </section>
  const error = state.phase === 'disconnected' ? undefined : state.issue === undefined ? state.error ?? state.info?.error : t(state.issue)
  let status: string | undefined
  if (state.phase === 'idle' || state.phase === 'loading') status = t('loading')
  else if (state.phase === 'creating' || state.phase === 'connecting' || state.phase === 'disconnected') status = t(state.phase)
  else if (state.info?.state === 'exited') status = t('exited', { code: String(state.info.exitCode ?? '—') })
  else if (state.info?.state === 'failed') status = t('unavailable')
  else if (state.phase === 'closed') status = t('closed')
  const ended = state.info?.state === 'exited' || state.phase === 'closed'
  const retry = !ended && (state.phase === 'failed' || state.phase === 'disconnected')
  const readOnly = state.phase === 'connected' && state.info?.state === 'running' && !state.writable
  // An Agent terminal the person took over can go back to its Agent until that Agent gives the terminal up.
  const returnable = state.phase === 'connected' && state.info?.state === 'running' && state.info.origin === 'agent'
    && state.info.control === 'user' && state.info.agentReleased !== true
  let retryKey: 'reconnect' | 'retry' = 'retry'
  if (state.phase === 'disconnected') retryKey = 'reconnect'
  return (
    <section className={css.root} data-sidebar-terminal>
      {(status !== undefined || retry || readOnly) && <div className={css.status} role="status">
        {status}
        {readOnly && <>{t('readonly')} <Button variant="outline" size="sm" onClick={connectTerminal}>{t('control')}</Button></>}
        {retry && (state.info === undefined
          ? <Button variant="outline" size="sm" onClick={refreshTerminal}>{t(retryKey)}</Button>
          : <Button variant="outline" size="sm" onClick={connectTerminal}>{t('reconnect')}</Button>)}
        {ended && newTerminal}
      </div>}
      {returnable && <TerminalHandBack model={model} t={t} />}
      {state.info !== undefined && <TerminalScreen state={state} model={model} visible={tab.visible} label={t('title')} theme={theme}
        belowHandBack={returnable} openUrl={openUrl} openFile={openFile} commandKey={commandKey} registerFind={registerTabFind}
        registerBlocks={registerTabBlocks} isBlockKey={isBlockKey} t={t} />}
      {error !== undefined && <p className={css.error} role="alert">{t('failed', { message: error })}</p>}
    </section>
  )
}

/**
 * xterm.js reports the person's input and terminal-protocol replies through the same data event, so input that
 * follows a person's gesture within this window counts as typed; IME commits arrive in a later task. Scrolling is
 * not a gesture: xterm turns the wheel into arrow keys on the alternate screen, and reading must not take over.
 */
const TYPED_INPUT_WINDOW_MS = 250
const INPUT_GESTURES = ['keydown', 'beforeinput', 'paste', 'compositionend', 'drop', 'mousedown', 'touchstart'] as const
/** Focus-in and focus-out reports (DECSET 1004) that xterm.js sends when a click focuses the screen. */
const FOCUS_REPORTS = new Set(['\x1b[I', '\x1b[O'])

/* oxlint-disable typescript/no-non-null-assertion -- React sets the DOM ref, then these effects initialize and use the emulator. */
/**
 * The emulator, its find bar and its links. While the screen is visible it offers its find bar to the find shortcut:
 * the first press opens the bar, later ones select its term. A plain term searches as it is typed; a regular
 * expression runs only on Enter or the step buttons, so a half-typed or backtracking pattern does not run on every key.
 * Links open only with the platform's primary modifier held, so a plain click still selects text.
 * Commands the shell marked show a state bar on their prompt row; it opens a menu that copies the command or its output,
 * and while the screen is visible the block shortcuts step between those prompts.
 */
function TerminalScreen({
  state, model, visible, label, theme, belowHandBack, openUrl, openFile, commandKey, registerFind, registerBlocks, isBlockKey, t,
}: {
  state: TerminalViewState
  model: TerminalView
  visible: boolean
  label: string
  theme: ThemeSnapshot
  /** The hand-back action holds the top-right corner, so the find bar floats below it. */
  belowHandBack: boolean
  openUrl: (url: string) => void
  openFile: (path: string, line: number | undefined) => void
  /** Whether links follow Command-click rather than Control-click. */
  commandKey: boolean
  /** Offer the find bar to the find shortcut; returns the withdrawal. */
  registerFind: (open: () => void) => () => void
  /** Offer the step between block prompts to the block shortcuts; returns the withdrawal. */
  registerBlocks: (step: (direction: TerminalBlockDirection) => boolean) => () => void
  /** Whether a key press is bound to a block shortcut. */
  isBlockKey: (event: KeyboardEvent) => boolean
} & PropsLocale<'sidebarTerminal'>): ReactNode {
  const element = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal>(undefined)
  const fit = useRef<FitAddon>(undefined)
  const finder = useRef<SearchAddon>(undefined)
  const marks = useRef<TerminalBlocks>(undefined)
  const searchField = useRef<HTMLInputElement>(null)
  const colors = useRef<TerminalTheme>(undefined)
  const lastRevision = useRef(0)
  const copyNotices = useRef(0)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState(EMPTY_SEARCH)
  const [results, setResults] = useState<TerminalSearchResults>()
  const [blockMenu, setBlockMenu] = useState<TerminalBlockTarget>()
  const [copyFailure, setCopyFailure] = useState<{ readonly id: number; readonly text: string }>()
  const fontFamily = terminalFontFamily(theme.fontFamilies.terminal)
  const fontSize = theme.fontSizes.terminal
  const linkHint = t(commandKey ? 'link.hintMac' : 'link.hint')
  const current = useRef({ state, visible, fontFamily, fontSize, query, commandKey, linkHint, openUrl, openFile, isBlockKey, t })
  current.current = { state, visible, fontFamily, fontSize, query, commandKey, linkHint, openUrl, openFile, isBlockKey, t }

  useLayoutEffect(() => {
    const node = element.current!
    // Block marks are xterm decorations, which xterm still lists as proposed API.
    const xterm = new Terminal({
      minimumContrastRatio: 4.5, cursorBlink: true, fontSize: current.current.fontSize, fontFamily: current.current.fontFamily,
      scrollback: current.current.state.environment?.scrollback ?? 0, allowProposedApi: true,
    })
    const addon = new FitAddon()
    xterm.loadAddon(addon)
    const search = new SearchAddon({ highlightLimit: SEARCH_LIMIT })
    xterm.loadAddon(search)
    const follows = (event: MouseEvent): boolean => followsLink(event, current.current.commandKey)
    const showHint = (): void => { node.title = current.current.linkHint }
    const hideHint = (): void => { node.removeAttribute('title') }
    xterm.loadAddon(new WebLinksAddon((event, uri) => {
      if (follows(event) && isWebAddress(uri)) current.current.openUrl(uri)
    }, { hover: showHint, leave: hideHint }))
    xterm.open(node)
    // xterm turns arrow keys into shell input and stops the event, so on the Web the window never sees a block shortcut.
    // Declining it here lets it bubble; a full-screen program has no blocks to step through and keeps the key.
    xterm.attachCustomKeyEventHandler(event => event.type !== 'keydown' || xterm.buffer.active.type !== 'normal'
      || !current.current.isBlockKey(event))
    const files = xterm.registerLinkProvider(fileLinkProvider(xterm, {
      follows, hover: showHint, leave: hideHint, open: (path, line) => { current.current.openFile(path, line) },
    }))
    const palette = new TerminalTheme(xterm)
    colors.current = palette
    const blocks = new TerminalBlocks(xterm, block => blockLabel(block, current.current.t), (target) => { setBlockMenu(target) })
    marks.current = blocks
    const cursor = observeTerminalCursor(xterm, node, () => palette.cursor)
    xterm.textarea?.setAttribute('aria-label', label)
    const selectAll = (): void => { xterm.selectAll() }
    const found = search.onDidChangeResults(({ resultIndex, resultCount }) => { setResults({ index: resultIndex, count: resultCount }) })
    const inputElement = xterm.textarea
    inputElement?.setAttribute('data-terminal-input', '')
    inputElement?.addEventListener('dsh-terminal-select-all', selectAll)
    terminal.current = xterm
    fit.current = addon
    finder.current = search
    lastRevision.current = 0
    let gestureAt = Number.NEGATIVE_INFINITY
    const gesture = (): void => { gestureAt = performance.now() }
    for (const type of INPUT_GESTURES) node.addEventListener(type, gesture, { capture: true, passive: true })
    const input = xterm.onData((data) => {
      model.write(data, performance.now() - gestureAt < TYPED_INPUT_WINDOW_MS && !FOCUS_REPORTS.has(data))
    })
    const ime = observeImeCommits(xterm, node)
    const measure = (): void => {
      if (!current.current.visible || !current.current.state.writable || node.clientWidth === 0 || node.clientHeight === 0) return
      fitScreen(xterm, addon, current.current.state, model)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      inputElement?.removeEventListener('dsh-terminal-select-all', selectAll)
      ime.dispose()
      observer.disconnect()
      for (const type of INPUT_GESTURES) node.removeEventListener(type, gesture, { capture: true })
      input.dispose()
      found.dispose()
      files.dispose()
      cursor.dispose()
      palette.dispose()
      blocks.dispose()
      xterm.dispose()
      terminal.current = undefined
      fit.current = undefined
      finder.current = undefined
      marks.current = undefined
      setBlockMenu(undefined)
    }
  }, [model])

  useLayoutEffect(() => {
    const style = getComputedStyle(element.current!)
    colors.current!.update(style.backgroundColor, style.color)
  }, [theme, model])

  useLayoutEffect(() => {
    const xterm = terminal.current!
    if (xterm.options.fontFamily === fontFamily && xterm.options.fontSize === fontSize) return
    // xterm remeasures cells on option change; refit so the Host grid follows the new cell size.
    xterm.options.fontFamily = fontFamily
    xterm.options.fontSize = fontSize
    const { state: live, visible: shown } = current.current
    if (shown && live.writable && element.current!.clientWidth && element.current!.clientHeight) {
      fitScreen(xterm, fit.current!, live, model)
    }
  }, [fontFamily, fontSize, model])

  useLayoutEffect(() => {
    const xterm = terminal.current!
    const blocks = marks.current!
    const render = state.render
    if (render === undefined || render.revision <= lastRevision.current) return
    lastRevision.current = render.revision
    if (render.frame.type === 'snapshot') {
      xterm.reset()
      blocks.reset()
      xterm.resize(render.frame.info.cols, render.frame.info.rows)
    }
    const update = render.frame.blocks
    // Block rows hold once the frame's text is on the screen, so they are applied in its write callback.
    xterm.write(render.frame.type === 'snapshot' ? render.frame.screen : render.frame.data, () => {
      if (update !== undefined) blocks.apply(update)
      model.acknowledge(render.revision)
    })
  }, [state.render, model])

  useLayoutEffect(() => {
    const xterm = terminal.current!
    xterm.options.disableStdin = !state.writable
    if (visible && state.writable && element.current?.clientWidth && element.current.clientHeight) {
      fitScreen(xterm, fit.current!, state, model)
    } else if (state.info !== undefined && !state.writable) xterm.resize(state.info.cols, state.info.rows)
  }, [visible, state.writable, state.info?.cols, state.info?.rows, model])
  useEffect(() => {
    terminal.current!.textarea?.setAttribute('aria-label', label)
  }, [label])
  useEffect(() => { if (visible && state.writable) terminal.current!.focus() }, [visible, state.writable])

  const runSearch = useCallback((next: TerminalSearchQuery, direction: TerminalSearchDirection, incremental: boolean): void => {
    if (!searchTerminal(finder.current!, terminal.current!, next, direction, incremental)) setResults(NO_RESULTS)
  }, [])
  const openSearch = useCallback((): void => {
    const field = searchField.current
    if (field !== null) {
      field.focus()
      field.select()
      return
    }
    setSearching(true)
    // Reopening shows a plain term's matches again; a regular expression waits for Enter, as while typing.
    const { query: last } = current.current
    if (last.term !== '' && !last.regex) runSearch(last, 'next', true)
  }, [runSearch])
  useEffect(() => visible ? registerFind(openSearch) : undefined, [visible, registerFind, openSearch])
  const changeQuery = useCallback((next: TerminalSearchQuery): void => {
    // The addon compares options with the ones it just stored, so a changed option alone would keep the old highlights.
    // A regular expression clears them too: the matches shown belong to a pattern that no longer runs.
    if (next.regex || next.caseSensitive !== query.caseSensitive || next.regex !== query.regex) finder.current!.clearDecorations()
    setQuery(next)
    // A regular expression runs only on Enter: a half-typed pattern, or one that backtracks without end, would otherwise
    // run over the whole scrollback on every key.
    if (next.regex) setResults(undefined)
    else runSearch(next, 'next', true)
  }, [query, runSearch])
  const findNext = useCallback(() => { runSearch(query, 'next', false) }, [query, runSearch])
  const findPrevious = useCallback(() => { runSearch(query, 'previous', false) }, [query, runSearch])
  const closeSearch = useCallback(() => {
    setSearching(false)
    setResults(undefined)
    finder.current!.clearDecorations()
    terminal.current!.focus()
  }, [])

  const stepBlocks = useCallback((direction: TerminalBlockDirection): boolean => marks.current!.step(direction), [])
  useEffect(() => visible ? registerBlocks(stepBlocks) : undefined, [visible, registerBlocks, stepBlocks])
  const closeBlockMenu = useCallback(() => { setBlockMenu(undefined) }, [])
  // The menu can ask after this screen's cleanup and before its own, when the emulator is already gone.
  const terminalInput = useCallback((): HTMLElement | null => terminal.current?.textarea ?? null, [])
  const dismissCopyFailure = useCallback(() => { setCopyFailure(undefined) }, [])
  const copyBlock = useCallback(async (block: TerminalBlock, part: TerminalBlockPart): Promise<void> => {
    setBlockMenu(undefined)
    terminal.current!.focus()
    const { t: translate } = current.current
    let failure: string | undefined
    try {
      // The command is already in the block; the output is read from the Host screen, which holds the rows.
      const text = part === 'command' && block.command !== undefined
        ? block.command.text : (await model.blockText(block.sequence, part))?.text
      if (text === undefined) failure = translate('block.copyFailed')
      else if (!await writeClipboard(text)) failure = translate('copy.failed')
    } catch (error: unknown) {
      failure = translate('failed', { message: error instanceof Error ? error.message : String(error) })
    }
    if (failure !== undefined) setCopyFailure({ id: ++copyNotices.current, text: failure })
  }, [model])
  const copy = useCallback((block: TerminalBlock, part: TerminalBlockPart): void => { void copyBlock(block, part) }, [copyBlock])
  return <>
    {searching && <TerminalSearch query={query} results={results} belowHandBack={belowHandBack} field={searchField}
      onChange={changeQuery} onNext={findNext} onPrevious={findPrevious} onClose={closeSearch} t={t} />}
    <div className={css.screen} ref={element} />
    {blockMenu !== undefined && <TerminalBlockMenu target={blockMenu} onCopy={copy} onClose={closeBlockMenu}
      returnFocus={terminalInput} t={t} />}
    {copyFailure !== undefined && <Toast key={copyFailure.id} text={copyFailure.text} onDone={dismissCopyFailure} />}
  </>
}
/* oxlint-enable typescript/no-non-null-assertion */

/** Built-in terminal stack placed after the user's normalized list. */
const TERMINAL_FONT_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

function terminalFontFamily(list: string): string {
  return list === '' ? TERMINAL_FONT_STACK : `${list}, ${TERMINAL_FONT_STACK}`
}

function fitScreen(xterm: Terminal, fit: FitAddon, state: TerminalViewState, model: TerminalView): void {
  const dimensions = fit.proposeDimensions()
  const environment = state.environment
  if (dimensions === undefined || environment === undefined) return
  const cols = Math.min(dimensions.cols, environment.maxCols)
  const rows = Math.min(dimensions.rows, environment.maxRows)
  if (cols < 2 || rows < 1) return
  xterm.resize(cols, rows)
  model.resize(cols, rows)
}
