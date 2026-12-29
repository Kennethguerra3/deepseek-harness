// @vitest-environment jsdom
/** Terminal startup, title editing and xterm's screen lifetime. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { ILink, ILinkProvider, ITheme } from '@xterm/xterm'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { TerminalViewState } from '@deepseek-ai/dsh-api-terminal-controller/client'
import type {
  TerminalBlock, TerminalBlockPart, TerminalHandBackOutcome, TerminalScreenPage, WebTerminalId,
} from '@deepseek-ai/dsh-api-terminal-controller/types'
import { TerminalBody, type TerminalBodyProps } from '../src/client/terminal.tsx'
import { TerminalTitle } from '../src/client/TerminalTitle.tsx'
import { SEARCH_DECORATIONS } from '../src/client/terminal-theme.ts'
import type { TerminalLinkBuffer } from '../src/client/terminal-links.ts'
import css from '../src/client/terminal.module.css'
import { en, zh } from '../src/client/locales.ts'

const fake = vi.hoisted(() => ({
  terminals: [] as FakeTerminal[],
  dimensions: { cols: 120, rows: 40 } as { cols: number; rows: number } | undefined,
  searches: [] as FakeSearch[],
  webLinks: [] as { handler: (event: MouseEvent, uri: string) => void; options: { hover: () => void; leave: () => void } }[],
}))
/** The search addon: each search reports through `emit`, as the addon does when it decorates matches. */
class FakeSearch {
  readonly resultListeners: ((event: { resultIndex: number; resultCount: number }) => void)[] = []
  readonly disposeResults = vi.fn()
  readonly findNext = vi.fn((_term: string, _options?: object) => true)
  readonly findPrevious = vi.fn((_term: string, _options?: object) => true)
  readonly clearDecorations = vi.fn()
  constructor(readonly options: object) { fake.searches.push(this) }
  onDidChangeResults(listener: (event: { resultIndex: number; resultCount: number }) => void) {
    this.resultListeners.push(listener)
    return { dispose: this.disposeResults }
  }
  emit(resultIndex: number, resultCount: number) { for (const listener of this.resultListeners) listener({ resultIndex, resultCount }) }
}
/** A marker xterm keeps on one buffer row. */
class FakeMarker {
  isDisposed = false
  constructor(public line: number) {}
  dispose() { this.isDisposed = true; this.line = -1 }
}
/** A decoration that renders its element when the test asks, as xterm does on each refresh of its row. */
class FakeDecoration {
  isDisposed = false
  element: HTMLElement | undefined
  readonly renders: ((element: HTMLElement) => void)[] = []
  constructor(readonly marker: FakeMarker) {}
  onRender(listener: (element: HTMLElement) => void) { this.renders.push(listener); return { dispose: vi.fn() } }
  dispose() { this.isDisposed = true }
  render(): HTMLElement {
    this.element ??= document.createElement('div')
    for (const listener of this.renders) listener(this.element)
    return this.element
  }
}
class FakeTerminal {
  options: { disableStdin?: boolean; theme?: ITheme; fontFamily?: string; fontSize?: number }
  textarea: HTMLTextAreaElement | undefined = document.createElement('textarea')
  /** Every data subscriber; the emulator sends each delivery to all of them. */
  readonly dataListeners: ((data: string) => void)[] = []
  /** Text the emulator sends while handling an input event, as its own textarea handler does. */
  synchronousInput: string | undefined
  readonly disposeInput = vi.fn()
  readonly parser = { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) }
  renderFrame: (() => void) | undefined
  readonly disposeRender = vi.fn(() => { this.renderFrame = undefined })
  readonly onRender = vi.fn((listener: () => void) => {
    this.renderFrame = listener
    return { dispose: this.disposeRender }
  })
  readonly resize = vi.fn()
  readonly selectAll = vi.fn()
  readonly reset = vi.fn()
  readonly focus = vi.fn()
  readonly dispose = vi.fn()
  readonly write = vi.fn((_data: string, callback: () => void) => { callback() })
  readonly loadAddon = vi.fn()
  readonly clearSelection = vi.fn()
  readonly linkProviders: ILinkProvider[] = []
  readonly disposeLinks = vi.fn()
  readonly registerLinkProvider = vi.fn((provider: ILinkProvider) => {
    this.linkProviders.push(provider)
    return { dispose: this.disposeLinks }
  })
  readonly markers: FakeMarker[] = []
  readonly decorations: FakeDecoration[] = []
  readonly registerMarker = vi.fn((offset: number) => {
    const marker = new FakeMarker(this.buffer.active.baseY + this.buffer.active.cursorY + offset)
    this.markers.push(marker)
    return marker
  })
  readonly registerDecoration = vi.fn((options: { marker: FakeMarker }) => {
    const decoration = new FakeDecoration(options.marker)
    this.decorations.push(decoration)
    return decoration
  })
  readonly scrollToLine = vi.fn()
  keyHandler: ((event: KeyboardEvent) => boolean) | undefined
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { this.keyHandler = handler }
  /** The rows the link provider reads, one unwrapped line of single-width cells each. */
  lines: string[] = []
  readonly buffer: { readonly active: TerminalLinkBuffer & { type: 'normal' | 'alternate'; baseY: number; cursorY: number; viewportY: number; length: number } } = { active: {
    type: 'normal', baseY: 0, cursorY: 0, viewportY: 0, length: 24,
    getLine: (y: number) => {
      const text = this.lines[y]
      return text === undefined ? undefined : {
        isWrapped: false, length: text.length,
        getCell: (x: number) => ({ getChars: () => text.charAt(x), getWidth: () => 1 }),
      }
    },
    getNullCell: () => ({ getChars: () => '', getWidth: () => 1 }),
  } }
  constructor(options: object) { this.options = options; fake.terminals.push(this) }
  open(node: HTMLElement) {
    node.appendChild(this.textarea!)
    // xterm registers this listener when it opens, before the component wires its own.
    // It also handles keys there first, and stops the ones it turns into shell input.
    this.textarea!.addEventListener('keydown', (event) => {
      if (this.keyHandler?.(event) === false) return
      event.preventDefault()
      event.stopPropagation()
    }, true)
    this.textarea!.addEventListener('input', () => { if (this.synchronousInput !== undefined) this.emitData(this.synchronousInput) })
  }
  onData(listener: (data: string) => void) {
    this.dataListeners.push(listener)
    return {
      dispose: () => {
        const index = this.dataListeners.indexOf(listener)
        if (index >= 0) this.dataListeners.splice(index, 1)
        this.disposeInput()
      },
    }
  }
  /** A delivery from the emulator, or its own input path: xterm.input() throws text back here. */
  emitData(data: string) { for (const listener of [...this.dataListeners]) listener(data) }
  input(data: string) { this.emitData(data) }
}
vi.mock('@xterm/xterm', () => ({ Terminal: vi.fn(function (options: object) { return new FakeTerminal(options) }) }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { proposeDimensions() { return fake.dimensions } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: vi.fn(function (options: object) { return new FakeSearch(options) }) }))
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: vi.fn(function (handler: (event: MouseEvent, uri: string) => void, options: { hover: () => void; leave: () => void }) {
    const addon = { handler, options }
    fake.webLinks.push(addon)
    return addon
  }),
}))

let measure: (() => void) | undefined
const disconnect = vi.fn()
let boxWidth = 800
let boxHeight = 600
beforeEach(() => {
  fake.terminals.length = 0
  fake.searches.length = 0
  fake.webLinks.length = 0
  fake.dimensions = { cols: 120, rows: 40 }
  boxWidth = 800
  boxHeight = 600
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => boxWidth)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => boxHeight)
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { measure = callback } observe() {} disconnect = disconnect })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); disconnect.mockClear(); measure = undefined
})

const info = { id: 'terminal' as WebTerminalId, title: 'bash', shell: { path: '/bin/bash', name: 'bash', args: ['-i'] }, cwd: '/workspace', cols: 80, rows: 24, state: 'running' as const, exitCode: null, origin: 'user' as const, control: 'user' as const }
const environment = { cwd: '/workspace', maxCols: 200, maxRows: 100, scrollback: 1000, maxInputBytes: 1000, maxBufferedBytes: 100_000 }
const idle: TerminalViewState = { phase: 'idle', writable: false, environment }
const titleSurfaces = [
  {
    name: 'docked tab', selector: '[data-dockkit-tab]',
    wrap: (title: ReactNode) => <div role="tab" tabIndex={0} aria-selected data-dockkit-tab="tab"><span>{title}</span></div>,
  },
  {
    name: 'floating grip', selector: '[data-dockkit-float-grip]',
    wrap: (title: ReactNode) => <header data-dockkit-float-grip="pane"><div data-dockkit-float-title><span>{title}</span></div></header>,
  },
]
function mount(initial: TerminalViewState | undefined = idle, dictionary = en, commandKey = false) {
  let state: TerminalViewState | undefined = initial
  let visible = true
  let theme: ThemeSnapshot = {
    preference: 'light', fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: '', code: '', terminal: '' },
    active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 0,
  }
  const detach = vi.fn()
  const model = {
    mount: vi.fn(() => detach), refresh: vi.fn(async () => {}),
    rename: vi.fn(async () => {}), connect: vi.fn(), write: vi.fn(), resize: vi.fn(), acknowledge: vi.fn(),
    handBack: vi.fn(async (_confirmed: boolean): Promise<TerminalHandBackOutcome> => 'returned'),
    blockText: vi.fn(async (_sequence: number, _part: TerminalBlockPart): Promise<TerminalScreenPage | undefined> => (
      { text: 'hola', totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false })),
  }
  const openTab = vi.fn()
  const openResource = vi.fn()
  const actions = { openTab, openResource }
  const tab = () => ({ tab: { id: 'tab', title: 'Terminal', visible, actions } })
  const sidebarBrowser = vi.fn(() => true)
  const fileAddress = vi.fn((path: string, directory: string | undefined): string | undefined => `file:${directory ?? '?'}|${path}`)
  // The find bar each page offers to the shortcut, by occurrence key.
  const finders = new Map<string, () => void>()
  const registerFind = vi.fn((key: string, open: () => void) => {
    finders.set(key, open)
    return () => { finders.delete(key) }
  })
  // The block step each page offers to the block shortcuts, by occurrence key.
  const steppers = new Map<string, (direction: 'previous' | 'next') => boolean>()
  const registerBlocks = vi.fn((key: string, step: (direction: 'previous' | 'next') => boolean) => {
    steppers.set(key, step)
    return () => { steppers.delete(key) }
  })
  const isBlockKey = vi.fn((_event: KeyboardEvent) => false)
  // The test supplies the owner and model hooks consumed here; the remaining slot props are framework-owned.
  const slot = {
    view: () => model,
    useTerminal: (_key: string, select?: (value: TerminalViewState | undefined) => unknown) => select === undefined ? state : select(state),
    useTheme: (select: (value: ThemeSnapshot) => unknown) => select(theme),
    useTabInfo: tab, t: makeTranslate(dictionary),
  } as unknown as TerminalBodyProps
  const props: TerminalBodyProps = { ...slot, sidebarBrowser, fileAddress, commandKey, registerFind, registerBlocks, isBlockKey }
  const view = render(<TerminalBody {...props} />)
  return {
    view, props, model, detach, openTab, openResource, sidebarBrowser, fileAddress, finders, registerFind, steppers, isBlockKey,
    /** Press the find shortcut while this page is the command target. */
    find() { act(() => { finders.get('tab')!() }) },
    changeTheme(next: Partial<ThemeSnapshot> = {}) {
      theme = { ...theme, ...next, revision: theme.revision + 1 }
      view.rerender(<TerminalBody {...props} />)
    },
    update(next: TerminalViewState | undefined, shown = visible) {
      state = next; visible = shown; view.rerender(<TerminalBody {...props} />)
    },
  }
}

it('mounts automatic startup and offers retry only when startup fails', () => {
  const h = mount({ ...idle, phase: 'loading', environment: undefined })
  expect(h.model.mount).toHaveBeenCalledOnce()
  expect(h.view.getByRole('status').textContent).toBe(en.loading)
  expect(h.view.queryByRole('combobox')).toBeNull()
  expect(h.view.queryByRole('button')).toBeNull()
  h.update({ ...idle, phase: 'failed', error: 'unavailable' })
  expect(h.view.getByRole('alert').textContent).toContain('unavailable')
  fireEvent.click(h.view.getByRole('button', { name: en.retry }))
  expect(h.model.refresh).toHaveBeenCalledOnce()
  h.update({ ...idle, phase: 'disconnected' })
  fireEvent.click(h.view.getByRole('button', { name: en.reconnect }))
  expect(h.model.refresh).toHaveBeenCalledTimes(2)
  h.update({ ...idle, phase: 'creating' })
  expect(h.view.getByRole('status').textContent).toBe(en.creating)
  h.update({ ...idle, phase: 'closing' })
  expect(h.view.queryByRole('status')).toBeNull()
  expect(h.view.queryByRole('button')).toBeNull()
  h.update(undefined)
  expect(h.view.container.childElementCount).toBe(0)
  expect(h.model.mount).toHaveBeenCalledOnce()
})

it('shows only the terminal screen while connected and detaches on unmount', () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  expect(h.view.getByRole('textbox', { name: en.title })).toBeDefined()
  expect(h.view.queryByRole('status')).toBeNull()
  expect(h.view.queryByRole('button')).toBeNull()
  expect(h.view.queryByRole('combobox')).toBeNull()
  expect(h.view.queryByRole('heading')).toBeNull()
  expect(h.view.queryByText('/workspace')).toBeNull()
  expect(h.view.container.querySelector('header')).toBeNull()
  h.view.unmount()
  expect(h.detach).toHaveBeenCalledOnce()
})

it('keeps one emulator across rename and locale updates, applies snapshots and output once, and releases listeners', () => {
  const snapshot: TerminalViewState = { ...idle, info, phase: 'connected', writable: true, render: { revision: 1, frame: { type: 'snapshot', writable: true, sequence: 0, info, screen: 'restored' } } }
  const h = mount(snapshot)
  const terminal = fake.terminals[0]!
  expect(terminal.textarea!.hasAttribute('data-terminal-input')).toBe(true)
  terminal.textarea!.dispatchEvent(new Event('dsh-terminal-select-all'))
  expect(terminal.selectAll).toHaveBeenCalledOnce()
  expect(h.model.write).not.toHaveBeenCalled()
  expect(terminal.reset).toHaveBeenCalledOnce()
  expect(terminal.write).toHaveBeenCalledWith('restored', expect.any(Function))
  expect(h.model.acknowledge).toHaveBeenCalledWith(1)
  expect(terminal.focus).toHaveBeenCalledOnce()
  terminal.emitData('help\t')
  expect(h.model.write).toHaveBeenCalledWith('help\t', false)
  h.update({ ...snapshot, render: { revision: 2, frame: { type: 'output', sequence: 1, data: 'live' } } })
  expect(terminal.write).toHaveBeenCalledWith('live', expect.any(Function))
  h.update({ ...snapshot, render: { revision: 2, frame: { type: 'output', sequence: 1, data: 'duplicate' } } })
  expect(terminal.write).toHaveBeenCalledTimes(2)
  h.update({ ...snapshot, info: { ...info, title: 'Development' } })
  h.view.rerender(<TerminalBody {...h.props} t={makeTranslate(zh)} />)
  expect(fake.terminals).toHaveLength(1)
  expect(terminal.textarea?.getAttribute('aria-label')).toBe(zh.title)
  h.view.unmount()
  expect(terminal.dispose).toHaveBeenCalledOnce()
  expect(terminal.disposeInput).toHaveBeenCalledTimes(2)
  expect(disconnect).toHaveBeenCalledOnce()
})

it('marks emulator input as typed only shortly after a person gesture, never for focus reports or scrolling', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  const snapshot: TerminalViewState = { ...idle, info, phase: 'connected', writable: true }
  const h = mount(snapshot)
  const terminal = fake.terminals[0]!
  terminal.emitData('\x1b[?1;2c')
  expect(h.model.write).toHaveBeenLastCalledWith('\x1b[?1;2c', false)
  fireEvent.keyDown(terminal.textarea!, { key: 'l' })
  now.mockReturnValue(1100)
  terminal.emitData('l')
  expect(h.model.write).toHaveBeenLastCalledWith('l', true)
  now.mockReturnValue(1400)
  terminal.emitData('\x1b[I')
  expect(h.model.write).toHaveBeenLastCalledWith('\x1b[I', false)
  fireEvent.paste(terminal.textarea!)
  terminal.emitData('pasted')
  expect(h.model.write).toHaveBeenLastCalledWith('pasted', true)
  now.mockReturnValue(2000)
  fireEvent.mouseDown(terminal.textarea!)
  terminal.emitData('\x1b[I')
  expect(h.model.write).toHaveBeenLastCalledWith('\x1b[I', false)
  terminal.emitData('\x1b[O')
  expect(h.model.write).toHaveBeenLastCalledWith('\x1b[O', false)
  terminal.emitData('\x1b[<0;3;4M')
  expect(h.model.write).toHaveBeenLastCalledWith('\x1b[<0;3;4M', true)
  now.mockReturnValue(3000)
  fireEvent.wheel(terminal.textarea!)
  terminal.emitData('\x1b[B')
  expect(h.model.write).toHaveBeenLastCalledWith('\x1b[B', false)
  h.view.unmount()
  now.mockReturnValue(1450)
  fireEvent.keyDown(terminal.textarea!, { key: 'x' })
})

/** Dispatch the browser input event an input method produces for committed, non-composing text. */
function imeInsert(textarea: HTMLTextAreaElement, init: { data?: string | null; inputType?: string; isComposing?: boolean } = {}): void {
  textarea.dispatchEvent(new InputEvent('input', {
    data: init.data === undefined ? ' ' : init.data,
    inputType: init.inputType ?? 'insertText',
    isComposing: init.isComposing ?? false,
    bubbles: true,
    composed: true,
  }))
}
const flushTimers = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

it('delivers IME text the emulator drops, as iOS Chinese input methods report the commit', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  // xterm.js leaves this commit to its deferred helper-textarea diff: the keydown reports the
  // composition key, and the text only reaches the textarea afterwards.
  fireEvent.keyDown(terminal.textarea!, { key: ' ', code: 'Space', keyCode: 229 })
  imeInsert(terminal.textarea!)
  expect(h.model.write).not.toHaveBeenCalled()
  await flushTimers()
  expect(h.model.write).toHaveBeenCalledExactlyOnceWith(' ', true)
  h.view.unmount()
})

it('keeps a commit the emulator sends during the input event, without a preceding keydown', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  // An emoji picker or a predictive-bar word commits this way: no keydown, and xterm sends it.
  terminal.synchronousInput = ' '
  imeInsert(terminal.textarea!)
  await flushTimers()
  expect(h.model.write).toHaveBeenCalledExactlyOnceWith(' ', false)
  h.view.unmount()
})

it('keeps the emulator delivery when its deferred diff wins the race', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  fireEvent.keyDown(terminal.textarea!, { key: ' ', code: 'Space', keyCode: 229 })
  imeInsert(terminal.textarea!)
  terminal.emitData(' ')
  await flushTimers()
  expect(h.model.write).toHaveBeenCalledExactlyOnceWith(' ', true)
  h.view.unmount()
})

it('does not let unrelated deliveries hide a commit the emulator dropped', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  fireEvent.keyDown(terminal.textarea!, { key: ' ', code: 'Space', keyCode: 229 })
  imeInsert(terminal.textarea!)
  // A terminal-protocol reply travels through the same data event while the commit is undecided.
  terminal.emitData('\x1b[I')
  await flushTimers()
  expect(h.model.write.mock.calls.filter(([data]) => data === ' ')).toEqual([[' ', true]])
  h.view.unmount()
})

it('delivers back-to-back commits that the emulator drops', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  fireEvent.keyDown(terminal.textarea!, { key: ' ', code: 'Space', keyCode: 229 })
  imeInsert(terminal.textarea!, { data: ' ' })
  imeInsert(terminal.textarea!, { data: '，' })
  await flushTimers()
  expect(h.model.write.mock.calls).toEqual([[' ', true], ['，', true]])
  h.view.unmount()
})

it('never repeats a character the emulator already sent for the same keystroke', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  // A physical keyboard sends the character on keypress and still inserts it into the textarea.
  fireEvent.keyDown(terminal.textarea!, { key: ' ', code: 'Space', keyCode: 32 })
  terminal.emitData(' ')
  imeInsert(terminal.textarea!, { data: ' ' })
  await flushTimers()
  expect(h.model.write).toHaveBeenCalledExactlyOnceWith(' ', true)
  h.view.unmount()
})

it('stops considering a commit once its keystroke ends', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  fireEvent.keyDown(terminal.textarea!, { key: ' ', code: 'Space', keyCode: 229 })
  fireEvent.keyUp(terminal.textarea!, { key: ' ', code: 'Space', keyCode: 229 })
  // xterm delivers such an insertion itself once its own keystroke gate has cleared.
  imeInsert(terminal.textarea!, { data: ' ' })
  await flushTimers()
  expect(h.model.write).not.toHaveBeenCalled()
  h.view.unmount()
})

it('ignores an insertion that no composition key preceded', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  imeInsert(fake.terminals[0]!.textarea!, { data: 'a' })
  await flushTimers()
  expect(h.model.write).not.toHaveBeenCalled()
  h.view.unmount()
})

it('leaves composing, empty and non-text input events to the emulator', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  imeInsert(terminal.textarea!, { data: 'n', isComposing: true })
  imeInsert(terminal.textarea!, { data: '你', inputType: 'insertCompositionText' })
  imeInsert(terminal.textarea!, { data: '' })
  imeInsert(terminal.textarea!, { data: null })
  imeInsert(terminal.textarea!, { data: '', inputType: 'deleteContentBackward' })
  await flushTimers()
  expect(h.model.write).not.toHaveBeenCalled()
  h.view.unmount()
})

it('drops a pending IME commit when the screen unmounts first', async () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  imeInsert(fake.terminals[0]!.textarea!)
  h.view.unmount()
  await flushTimers()
  expect(h.model.write).not.toHaveBeenCalled()
})

it('displays disconnect, close and exit states and offers explicit reconnection and takeover', () => {
  const h = mount({ ...idle, info, phase: 'connecting' })
  expect(h.view.getByRole('status').textContent).toBe(en.connecting)
  h.update({ ...idle, info, phase: 'connected' })
  expect(h.view.getByRole('status').textContent).toContain(en.readonly)
  expect(fake.terminals[0]!.options.disableStdin).toBe(true)
  fireEvent.click(h.view.getByRole('button', { name: en.control }))
  expect(h.model.connect).toHaveBeenCalledOnce()
  for (const phase of ['disconnected', 'failed'] as const) {
    h.update({ ...idle, info, phase })
    fireEvent.click(h.view.getByRole('button', { name: en.reconnect }))
  }
  expect(h.model.connect).toHaveBeenCalledTimes(3)
  h.update({ ...idle, info, phase: 'closing' })
  expect(h.view.queryByRole('status')).toBeNull()
  h.update({ ...idle, info, phase: 'closed' })
  expect(h.view.getByRole('status').textContent).toContain(en.closed)
  h.update({ ...idle, info: { ...info, state: 'exited', exitCode: 5 }, phase: 'connected' })
  expect(h.view.getByRole('status').textContent).toContain('Process exited (5)')
  h.update({ ...idle, info: { ...info, state: 'exited', error: 'provider stopped' }, phase: 'connected' })
  expect(h.view.getByRole('status').textContent).toContain('Process exited (—)')
  expect(h.view.getByRole('alert').textContent).toContain('provider stopped')
  h.update({ ...idle, info: { ...info, state: 'failed', error: 'provider unreachable' }, phase: 'connected' })
  expect(h.view.getByRole('status').textContent).toBe(en.unavailable)
})

const takenOver = { ...info, origin: 'agent' as const, control: 'user' as const, sandboxMode: 'workspace-write' as const }

it('offers hand-back only for a running Agent terminal the person controls and its Agent still holds', () => {
  const h = mount({ ...idle, info: takenOver, phase: 'connected', writable: true })
  const offered = () => h.view.queryByRole('button', { name: en['handBack.action'] }) !== null
  expect(offered()).toBe(true)
  // A window without input control can still hand the terminal back.
  h.update({ ...idle, info: takenOver, phase: 'connected' })
  expect(offered()).toBe(true)
  const withheld: TerminalViewState[] = [
    { ...idle, info: { ...takenOver, control: 'agent' }, phase: 'connected', writable: true },
    { ...idle, info: { ...takenOver, agentReleased: true }, phase: 'connected', writable: true },
    { ...idle, info: { ...takenOver, state: 'exited' }, phase: 'connected' },
    { ...idle, info: takenOver, phase: 'disconnected' },
    { ...idle, info, phase: 'connected', writable: true },
  ]
  for (const state of withheld) {
    h.update(state)
    expect(offered()).toBe(false)
  }
})

it('hands a terminal back at once at the shell prompt and after the person confirms otherwise', async () => {
  const h = mount({ ...idle, info: takenOver, phase: 'connected', writable: true }, zh)
  const action = h.view.getByRole('button', { name: zh['handBack.action'] })
  fireEvent.click(action)
  await waitFor(() => { expect(h.model.handBack).toHaveBeenCalledExactlyOnceWith(false) })
  expect(h.view.queryByRole('dialog')).toBeNull()

  h.model.handBack.mockResolvedValueOnce('needs-confirmation')
  fireEvent.click(action)
  const dismissed = await h.view.findByRole('dialog', { name: zh['handBack.confirmTitle'] })
  expect(dismissed.textContent).toContain(zh['handBack.confirmBody'])
  fireEvent.click(within(dismissed).getByRole('button', { name: zh['handBack.cancel'] }))
  expect(h.view.queryByRole('dialog')).toBeNull()
  expect(h.model.handBack).toHaveBeenCalledTimes(2)

  h.model.handBack.mockResolvedValueOnce('needs-confirmation')
  fireEvent.click(action)
  const confirmed = await h.view.findByRole('dialog')
  fireEvent.click(within(confirmed).getByRole('button', { name: zh['handBack.action'] }))
  await waitFor(() => { expect(h.model.handBack).toHaveBeenLastCalledWith(true) })
  await waitFor(() => { expect(h.view.queryByRole('dialog')).toBeNull() })
})

it('reports a failed hand-back in place, keeps the terminal usable and clears the notice on the next attempt', async () => {
  const h = mount({ ...idle, info: takenOver, phase: 'connected', writable: true })
  const action = h.view.getByRole('button', { name: en['handBack.action'] })
  h.model.handBack.mockRejectedValueOnce(new Error('connection lost'))
  fireEvent.click(action)
  expect((await h.view.findByRole('alert')).textContent).toContain('connection lost')
  expect(fake.terminals[0]!.options.disableStdin).toBe(false)
  h.model.handBack.mockRejectedValueOnce('offline')
  fireEvent.click(action)
  await waitFor(() => { expect(h.view.getByRole('alert').textContent).toContain('offline') })
  fireEvent.click(action)
  await waitFor(() => { expect(h.view.queryByRole('alert')).toBeNull() })
  expect(h.model.handBack).toHaveBeenCalledTimes(3)
})

it('sends one hand-back request at a time and keeps its action focusable meanwhile', async () => {
  const h = mount({ ...idle, info: takenOver, phase: 'connected', writable: true })
  const action = h.view.getByRole('button', { name: en['handBack.action'] })
  const pending = Promise.withResolvers<TerminalHandBackOutcome>()
  h.model.handBack.mockReturnValueOnce(pending.promise)
  action.focus()
  fireEvent.click(action)
  fireEvent.click(action)
  expect(h.model.handBack).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(action)
  pending.resolve('needs-confirmation')
  await h.view.findByRole('dialog')
  fireEvent.click(action)
  await waitFor(() => { expect(h.model.handBack).toHaveBeenCalledTimes(2) })
})

it('updates screen, cursor and selection colors without replacing the terminal or clearing output', () => {
  const colors = { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(23, 25, 29)' }
  vi.spyOn(window, 'getComputedStyle').mockImplementation(() => colors as CSSStyleDeclaration)
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  expect(terminal.options.theme).toMatchObject({
    background: colors.backgroundColor, foreground: colors.color, cursor: colors.color, selectionForeground: colors.backgroundColor,
  })
  const appliedTheme = terminal.options.theme
  h.changeTheme()
  expect(terminal.options.theme).toBe(appliedTheme)
  colors.backgroundColor = 'rgb(23, 25, 29)'
  colors.color = 'rgb(231, 233, 238)'
  h.changeTheme()
  expect(terminal.options.theme).toEqual({
    background: colors.backgroundColor, foreground: colors.color, cursor: colors.color, cursorAccent: colors.backgroundColor,
    selectionBackground: colors.color, selectionForeground: colors.backgroundColor, selectionInactiveBackground: colors.color,
  })
  expect(fake.terminals).toEqual([terminal])
  expect(terminal.reset).not.toHaveBeenCalled()
  expect(terminal.dispose).not.toHaveBeenCalled()
  expect(h.model.mount).toHaveBeenCalledOnce()
  expect(h.detach).not.toHaveBeenCalled()
})

it('applies the terminal font list and size and refits without replacing the terminal', () => {
  const state: TerminalViewState = { ...idle, info, phase: 'connected', writable: true }
  const h = mount(state)
  const terminal = fake.terminals[0]!
  const stack = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  expect(terminal.options.fontFamily).toBe(stack)
  h.model.resize.mockClear()
  h.changeTheme({ fontFamilies: { text: '"Inter"', code: '', terminal: '' } })
  expect(h.model.resize).not.toHaveBeenCalled()
  fake.dimensions = { cols: 100, rows: 30 }
  h.changeTheme({ fontFamilies: { text: '', code: '', terminal: '"MesloLGS NF"' } })
  expect(terminal.options.fontFamily).toBe(`"MesloLGS NF", ${stack}`)
  expect(h.model.resize).toHaveBeenCalledWith(100, 30)
  h.model.resize.mockClear()
  h.update(state, false)
  h.changeTheme({ fontFamilies: { text: '', code: '', terminal: '' } })
  expect(terminal.options.fontFamily).toBe(stack)
  expect(h.model.resize).not.toHaveBeenCalled()
  h.update(state, true)
  expect(terminal.options.fontSize).toBe(13)
  fake.dimensions = { cols: 90, rows: 25 }
  h.changeTheme({ fontSizes: { text: 14, code: 11, terminal: 16 } })
  expect(terminal.options.fontSize).toBe(16)
  expect(h.model.resize).toHaveBeenCalledWith(90, 25)
  expect(fake.terminals).toEqual([terminal])
  expect(terminal.dispose).not.toHaveBeenCalled()
})

it('reads the current theme on xterm render and releases the cursor listener on unmount', () => {
  const colors = { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(23, 25, 29)' }
  const cursor = document.createElement('span')
  cursor.className = 'xterm-cursor'
  cursor.style.backgroundColor = 'black'
  cursor.style.color = 'cyan'
  const readStyle = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => element === cursor ? readStyle(element) : colors as CSSStyleDeclaration)
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  const screen = terminal.textarea!.parentElement!
  screen.append(cursor)
  const appliedTheme = terminal.options.theme
  terminal.renderFrame?.()
  expect(screen.style.getPropertyValue('--terminal-cursor')).toBe('#ffffff')
  expect(screen.style.getPropertyValue('--terminal-cursor-accent')).toBe('#000000')
  expect(terminal.options.theme).toBe(appliedTheme)

  colors.backgroundColor = 'rgb(23, 25, 29)'
  colors.color = 'rgb(231, 233, 238)'
  h.changeTheme()
  terminal.renderFrame?.()
  expect(screen.style.getPropertyValue('--terminal-cursor')).toBe(colors.color)
  expect(fake.terminals).toEqual([terminal])
  h.view.unmount()
  expect(terminal.disposeRender).toHaveBeenCalledOnce()
  expect(terminal.renderFrame).toBeUndefined()
})

it('fits only visible writable terminals with measurable dimensions and clamps the provider limits', () => {
  const state: TerminalViewState = { ...idle, info, phase: 'connected', writable: true }
  const h = mount(state)
  const terminal = fake.terminals[0]!
  expect(h.model.resize).toHaveBeenCalledWith(120, 40)
  h.model.resize.mockClear()
  fake.dimensions = { cols: 500, rows: 300 }
  measure?.()
  expect(h.model.resize).toHaveBeenCalledWith(200, 100)
  h.model.resize.mockClear()
  h.update(state, false)
  measure?.()
  h.update({ ...state, writable: false }, true)
  measure?.()
  expect(h.model.resize).not.toHaveBeenCalled()
  expect(terminal.resize).toHaveBeenLastCalledWith(80, 24)
  boxWidth = 0
  h.update(state)
  measure?.()
  boxWidth = 800; boxHeight = 0
  measure?.()
  h.update({ ...state, info: { ...info, cols: 81 } })
  expect(h.model.resize).not.toHaveBeenCalled()
  boxHeight = 600
  fake.dimensions = undefined
  measure?.()
  h.update({ ...state, environment: undefined })
  fake.dimensions = { cols: 40, rows: 20 }
  measure?.()
  h.update(state)
  for (const dimensions of [{ cols: 1, rows: 20 }, { cols: 40, rows: 0 }]) { fake.dimensions = dimensions; measure?.() }
  expect(h.model.resize).not.toHaveBeenCalled()
})

it.each(titleSurfaces)('shows saved and attached terminal names in the $name', (surface) => {
  const h = mount(idle)
  const chip = () => surface.wrap(<TerminalTitle {...h.props} />)
  const title = render(chip())
  expect(title.container.textContent).toBe('Terminal')
  h.update({ ...idle, title: 'Saved terminal' })
  title.rerender(chip())
  expect(title.container.textContent).toBe('Saved terminal')
  h.update({ ...idle, info })
  title.rerender(chip())
  expect(title.container.textContent).toBe('bash')
  expect(title.container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(title.container.querySelector('svg rect')).toBeNull()
})

it.each(titleSurfaces)('badges agent control in the $name and, after takeover, a confined sandbox', (surface) => {
  const agentInfo = { ...info, origin: 'agent' as const, control: 'agent' as const, sandboxMode: 'workspace-write' as const }
  const h = mount({ ...idle, info: agentInfo })
  const chip = () => surface.wrap(<TerminalTitle {...h.props} />)
  const title = render(chip())
  const hint = (text: string) => title.getByText(text).closest('[title]')?.getAttribute('title')
  expect(title.container.textContent).toBe(`${en['badge.agent']}bash`)
  expect(hint(en['badge.agent'])).toBe(`${en['badge.agentHint']} ${en['badge.workspaceWriteHint']}`)
  h.update({ ...idle, info: { ...agentInfo, control: 'user' } })
  title.rerender(chip())
  expect(title.container.textContent).toBe(`${en['badge.sandbox']}bash`)
  expect(hint(en['badge.sandbox'])).toBe(en['badge.workspaceWriteHint'])
  h.update({ ...idle, info: { ...agentInfo, control: 'user', sandboxMode: 'read-only' } })
  title.rerender(chip())
  expect(hint(en['badge.sandbox'])).toBe(en['badge.readOnlyHint'])
  h.update({ ...idle, info: { ...agentInfo, sandboxMode: 'danger-full-access' } })
  title.rerender(chip())
  expect(hint(en['badge.agent'])).toBe(en['badge.agentHint'])
  h.update({ ...idle, info: { ...agentInfo, control: 'user', sandboxMode: 'danger-full-access' } })
  title.rerender(chip())
  expect(title.container.textContent).toBe('bash')
})

it.each(titleSurfaces)('renames from the $name pointer target, preserving dragging and isolating editor shortcuts', (surface) => {
  const h = mount({ ...idle, title: 'Saved terminal' })
  const outer = vi.fn()
  const title = render(<div onPointerDown={outer} onClick={outer} onDoubleClick={outer} onKeyDown={outer}>
    {surface.wrap(<TerminalTitle {...h.props} />)}
  </div>)
  fireEvent.pointerDown(title.getByText('Saved terminal'))
  expect(outer).toHaveBeenCalledOnce()
  outer.mockClear()
  fireEvent.doubleClick(title.container.querySelector(surface.selector)!)
  const input = title.getByRole('textbox', { name: en.rename }) as HTMLInputElement
  expect(document.activeElement).toBe(input)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe('Saved terminal'.length)
  fireEvent.pointerDown(input)
  fireEvent.click(input)
  fireEvent.doubleClick(input)
  fireEvent.keyDown(input, { key: 'ArrowLeft' })
  fireEvent.change(input, { target: { value: ' Development ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(h.model.rename).toHaveBeenCalledWith('Development')
  expect(h.model.rename).toHaveBeenCalledOnce()
  expect(title.queryByRole('textbox', { name: en.rename })).toBeNull()
  expect(outer).not.toHaveBeenCalled()
})

it.each(titleSurfaces)('handles Escape, unchanged names and IME composition while editing the $name', (surface) => {
  const h = mount({ ...idle, info })
  const title = render(surface.wrap(<TerminalTitle {...h.props} />))
  const edit = () => {
    fireEvent.doubleClick(title.container.querySelector(surface.selector)!)
    return title.getByRole('textbox', { name: en.rename })
  }
  let input = edit()
  fireEvent.change(input, { target: { value: 'Cancelled' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(h.model.rename).not.toHaveBeenCalled()
  input = edit()
  fireEvent.blur(input)
  expect(h.model.rename).not.toHaveBeenCalled()
  input = edit()
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.blur(input)
  expect(h.model.rename).not.toHaveBeenCalled()
  input = edit()
  fireEvent.change(input, { target: { value: '开发' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  expect(title.getByRole('textbox', { name: en.rename })).toBe(input)
  expect(h.model.rename).not.toHaveBeenCalled()
  fireEvent.blur(input)
  expect(h.model.rename).toHaveBeenCalledWith('开发')
})

it.each(titleSurfaces)('removes the native $name listener when its title unmounts', (surface) => {
  const h = mount({ ...idle, info })
  const outer = vi.fn()
  const seat = (shown: boolean) => <div onDoubleClick={outer}>
    {surface.wrap(shown && <TerminalTitle {...h.props} />)}
  </div>
  const title = render(seat(false))
  const chip = title.container.querySelector(surface.selector)!
  const add = vi.spyOn(chip, 'addEventListener')
  const remove = vi.spyOn(chip, 'removeEventListener')
  title.rerender(seat(true))
  const listener = add.mock.calls.find(([type]) => type === 'dblclick')?.[1]
  expect(listener).toBeTypeOf('function')
  title.rerender(seat(false))
  expect(remove).toHaveBeenCalledExactlyOnceWith('dblclick', listener)
  fireEvent.doubleClick(chip)
  expect(outer).toHaveBeenCalledOnce()
  expect(h.model.rename).not.toHaveBeenCalled()
})

it('starts a recovered screen with no local history when environment discovery is unavailable', () => {
  mount({ ...idle, info, environment: undefined })
  expect(fake.terminals[0]!.options).toHaveProperty('scrollback', 0)
})


it.each([en, zh])('translates known terminal failures while retaining unknown Host diagnostics', (dictionary) => {
  const h = mount(idle, dictionary)
  for (const issue of ['missingTerminal', 'inputFull', 'attachmentEnded', 'invalidOutput', 'terminalLimit'] as const) {
    h.update({ ...idle, phase: 'failed', issue, error: 'raw diagnostic' })
    expect(h.view.getByRole('alert').textContent).toContain(dictionary[issue])
    expect(h.view.getByRole('alert').textContent).not.toContain('raw diagnostic')
  }
  h.update({ ...idle, phase: 'failed', error: 'Host permission denied' })
  expect(h.view.getByRole('alert').textContent).toContain('Host permission denied')
})

it.each([en, zh])('offers an explicit new terminal for missing instances without retrying the lost process', (dictionary) => {
  const h = mount({ ...idle, phase: 'failed', issue: 'missingTerminal', error: 'raw Host diagnostic' }, dictionary)
  expect(h.view.getByRole('alert').textContent).toBe(dictionary.missingTerminal)
  expect(h.view.queryByRole('button', { name: dictionary.reconnect })).toBeNull()
  expect(h.view.queryByRole('button', { name: dictionary.retry })).toBeNull()
  expect(h.view.queryByRole('textbox')).toBeNull()
  fireEvent.click(h.view.getByRole('button', { name: dictionary.new }))
  expect(h.openTab).toHaveBeenCalledExactlyOnceWith('terminal', { replaceTab: true })
  expect(h.model.refresh).not.toHaveBeenCalled()
  expect(h.model.connect).not.toHaveBeenCalled()
})

it('removes a stale emulator when the Host confirms the terminal is missing', () => {
  const h = mount({ ...idle, info, phase: 'connected', writable: true })
  const terminal = fake.terminals[0]!
  h.update({ ...idle, info, phase: 'failed', issue: 'missingTerminal' })
  expect(terminal.dispose).toHaveBeenCalledOnce()
  expect(h.view.queryByRole('textbox')).toBeNull()
  expect(h.view.getByRole('button', { name: en.new })).toBeDefined()
})

it('keeps the screen on a temporary disconnect and presents reconnection without transport diagnostics', () => {
  const h = mount({ ...idle, info, phase: 'disconnected', error: 'Remote mux WebSocket closed: 1006' })
  expect(h.view.queryByRole('alert')).toBeNull()
  expect(h.view.getByRole('status').textContent).toContain(en.disconnected)
  expect(h.view.getByRole('textbox')).toBeDefined()
  expect(h.view.queryByRole('button', { name: en.new })).toBeNull()
  fireEvent.click(h.view.getByRole('button', { name: en.reconnect }))
  expect(h.model.connect).toHaveBeenCalledOnce()
  expect(h.openTab).not.toHaveBeenCalled()
})

it('offers a new terminal after process exit while preserving its final output for reading', () => {
  const h = mount({ ...idle, info: { ...info, state: 'exited', exitCode: 0 }, phase: 'failed' })
  expect(h.view.getByRole('textbox')).toBeDefined()
  expect(h.view.queryByRole('button', { name: en.reconnect })).toBeNull()
  fireEvent.click(h.view.getByRole('button', { name: en.new }))
  expect(h.openTab).toHaveBeenCalledExactlyOnceWith('terminal', { replaceTab: true })
})

const connected: TerminalViewState = { ...idle, info, phase: 'connected', writable: true }
const searchOptions = (overrides: object = {}) => ({
  caseSensitive: false,
  regex: false,
  incremental: true,
  decorations: SEARCH_DECORATIONS,
  ...overrides,
})

it('opens the find bar from the find shortcut, steps with Enter and Shift+Enter, and closes with Escape', () => {
  const h = mount(connected)
  const terminal = fake.terminals[0]!
  const search = fake.searches[0]!
  expect(search.options).toEqual({ highlightLimit: 1000 })
  expect(terminal.loadAddon).toHaveBeenCalledWith(search)
  expect(h.registerFind).toHaveBeenCalledExactlyOnceWith('tab', expect.any(Function))
  expect(h.view.queryByRole('search')).toBeNull()
  h.find()
  const field = h.view.getByRole('textbox', { name: en['search.title'] })
  expect(h.view.getByRole('search', { name: en['search.title'] })).toBeDefined()
  expect(field.getAttribute('placeholder')).toBe(en['search.placeholder'])
  expect(document.activeElement).toBe(field)
  fireEvent.change(field, { target: { value: 'error' } })
  expect(search.findNext).toHaveBeenLastCalledWith('error', searchOptions())
  act(() => { search.emit(2, 12) })
  expect(h.view.getByText('3 of 12').getAttribute('aria-live')).toBe('polite')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(search.findNext).toHaveBeenLastCalledWith('error', searchOptions({ incremental: false }))
  fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })
  expect(search.findPrevious).toHaveBeenLastCalledWith('error', searchOptions({ incremental: false }))
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
  fireEvent.keyDown(field, { key: 'a' })
  expect(search.findNext).toHaveBeenCalledTimes(2)
  expect(search.findPrevious).toHaveBeenCalledOnce()
  terminal.focus.mockClear()
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(h.view.queryByRole('search')).toBeNull()
  expect(search.clearDecorations).toHaveBeenCalledOnce()
  expect(terminal.focus).toHaveBeenCalledOnce()
})

it('offers the find bar to the shortcut only while the terminal is on screen', () => {
  const h = mount(connected)
  expect(h.finders.has('tab')).toBe(true)
  h.update(connected, false)
  expect(h.finders.has('tab')).toBe(false)
  h.update(connected, true)
  expect(h.finders.has('tab')).toBe(true)
  h.view.unmount()
  expect(h.finders.has('tab')).toBe(false)
})

it('steps, toggles options and closes from the find bar controls', () => {
  const h = mount(connected)
  const search = fake.searches[0]!
  h.find()
  fireEvent.change(h.view.getByRole('textbox', { name: en['search.title'] }), { target: { value: 'warn' } })
  expect(search.clearDecorations).not.toHaveBeenCalled()
  const matchCase = h.view.getByRole('button', { name: en['search.matchCase'] })
  expect(matchCase.textContent).toBe(en['search.matchCaseGlyph'])
  fireEvent.click(matchCase)
  expect(matchCase.getAttribute('aria-pressed')).toBe('true')
  // The addon keeps its highlights when only an option changes, so the screen clears them first.
  expect(search.clearDecorations).toHaveBeenCalledOnce()
  expect(search.findNext).toHaveBeenLastCalledWith('warn', searchOptions({ caseSensitive: true }))
  const regex = h.view.getByRole('button', { name: en['search.regex'] })
  expect(regex.textContent).toBe(en['search.regexGlyph'])
  fireEvent.click(regex)
  expect(regex.getAttribute('aria-pressed')).toBe('true')
  expect(search.clearDecorations).toHaveBeenCalledTimes(2)
  expect(search.findNext).toHaveBeenCalledTimes(2)
  fireEvent.click(h.view.getByRole('button', { name: en['search.previous'] }))
  expect(search.findPrevious).toHaveBeenLastCalledWith('warn', searchOptions({ caseSensitive: true, regex: true, incremental: false }))
  fireEvent.click(h.view.getByRole('button', { name: en['search.next'] }))
  expect(search.findNext).toHaveBeenLastCalledWith('warn', searchOptions({ caseSensitive: true, regex: true, incremental: false }))
  fireEvent.click(h.view.getByRole('button', { name: en['search.close'] }))
  expect(h.view.queryByRole('search')).toBeNull()
})

it('runs a regular expression only on Enter and says so until then, also after reopening', () => {
  const h = mount(connected)
  const search = fake.searches[0]!
  h.find()
  const field = h.view.getByRole('textbox', { name: en['search.title'] })
  const counter = () => h.view.getByRole('search').querySelector('[aria-live]')?.textContent
  fireEvent.click(h.view.getByRole('button', { name: en['search.regex'] }))
  expect(counter()).toBeUndefined()
  // A pattern that backtracks without end on a long run of `a` must not run while it is typed.
  fireEvent.change(field, { target: { value: '(a+)+$' } })
  expect(search.findNext).not.toHaveBeenCalled()
  expect(search.clearDecorations).toHaveBeenCalledTimes(2)
  expect(counter()).toBe(en['search.pending'])
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(search.findNext).toHaveBeenCalledExactlyOnceWith('(a+)+$', searchOptions({ regex: true, incremental: false }))
  act(() => { search.emit(0, 3) })
  expect(counter()).toBe('1 of 3')
  fireEvent.change(field, { target: { value: '(a+)+' } })
  expect(counter()).toBe(en['search.pending'])
  fireEvent.click(h.view.getByRole('button', { name: en['search.matchCase'] }))
  expect(search.clearDecorations).toHaveBeenCalledTimes(4)
  expect(search.findNext).toHaveBeenCalledOnce()
  fireEvent.keyDown(field, { key: 'Escape' })
  h.find()
  expect(search.findNext).toHaveBeenCalledOnce()
  expect(counter()).toBe(en['search.pending'])
  fireEvent.click(h.view.getByRole('button', { name: en['search.regex'] }))
  expect(search.findNext).toHaveBeenLastCalledWith('(a+)+', searchOptions({ caseSensitive: true }))
})

it('counts matches, marks an unknown position and the highlight limit, and reads an unfinished expression as no results', () => {
  const h = mount(connected, zh)
  const terminal = fake.terminals[0]!
  const search = fake.searches[0]!
  h.find()
  const field = h.view.getByRole('textbox', { name: zh['search.title'] })
  const counter = () => h.view.getByRole('search').querySelector('[aria-live]')?.textContent
  fireEvent.change(field, { target: { value: 'x' } })
  expect(counter()).toBeUndefined()
  act(() => { search.emit(-1, 1000) })
  expect(counter()).toBe('第 ? 项，共 1000+ 项')
  act(() => { search.emit(0, 0) })
  expect(counter()).toBe(zh['search.noResults'])
  act(() => { search.emit(4, 999) })
  expect(counter()).toBe('第 5 项，共 999 项')
  fireEvent.click(h.view.getByRole('button', { name: zh['search.regex'] }))
  fireEvent.change(field, { target: { value: '(' } })
  search.findNext.mockImplementationOnce(() => { throw new SyntaxError('Invalid regular expression: /(/: Unterminated group') })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(counter()).toBe(zh['search.noResults'])
  expect(search.clearDecorations).toHaveBeenCalledTimes(3)
  expect(terminal.clearSelection).toHaveBeenCalledOnce()
  fireEvent.change(field, { target: { value: '' } })
  expect(counter()).toBeUndefined()
})

it('reopens with the last term and its matches, and selects the term on a repeated shortcut', () => {
  const h = mount(connected)
  const terminal = fake.terminals[0]!
  const search = fake.searches[0]!
  h.find()
  const typed = h.view.getByRole('textbox', { name: en['search.title'] }) as HTMLInputElement
  fireEvent.change(typed, { target: { value: 'abc' } })
  typed.setSelectionRange(3, 3)
  terminal.textarea!.focus()
  h.find()
  expect(document.activeElement).toBe(typed)
  expect([typed.selectionStart, typed.selectionEnd]).toEqual([0, 3])
  fireEvent.keyDown(typed, { key: 'Escape' })
  search.findNext.mockClear()
  h.find()
  const reopened = h.view.getByRole('textbox', { name: en['search.title'] }) as HTMLInputElement
  expect(reopened.value).toBe('abc')
  expect(search.findNext).toHaveBeenCalledExactlyOnceWith('abc', searchOptions())
  fireEvent.keyDown(reopened, { key: 'Escape' })
  search.findNext.mockImplementationOnce(() => { throw new SyntaxError('Invalid regular expression') })
  h.find()
  expect(h.view.getByText(en['search.noResults'])).toBeDefined()
  const field = h.view.getByRole('textbox', { name: en['search.title'] })
  fireEvent.change(field, { target: { value: '' } })
  fireEvent.keyDown(field, { key: 'Escape' })
  search.findNext.mockClear()
  h.find()
  expect(search.findNext).not.toHaveBeenCalled()
})

it('floats the find bar below the hand-back action that holds the same corner', () => {
  const lowered = css.searchBelowHandBack
  if (lowered === undefined) throw new Error('searchBelowHandBack class missing from terminal.module.css')
  const h = mount({ ...idle, info: takenOver, phase: 'connected', writable: true })
  h.find()
  expect(h.view.getByRole('search').parentElement!.classList.contains(lowered)).toBe(true)
  h.update(connected)
  expect(h.view.getByRole('search').parentElement!.classList.contains(lowered)).toBe(false)
})

/** The links the file provider reports for one row. */
function fileLinks(terminal: FakeTerminal, y: number): ILink[] {
  let links: ILink[] | undefined
  terminal.linkProviders[0]!.provideLinks(y, (provided) => { links = provided })
  return links!
}

it('opens web links with Control-click in the side browser, or a new browser tab without one, and shows the hint', () => {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  const h = mount(connected)
  const [web] = fake.webLinks
  const screen = fake.terminals[0]!.textarea!.parentElement!
  web!.handler(new MouseEvent('click'), 'https://example.com/docs')
  web!.handler(new MouseEvent('click', { ctrlKey: true }), 'ftp://example.com/file')
  expect(h.openTab).not.toHaveBeenCalled()
  web!.handler(new MouseEvent('click', { ctrlKey: true }), 'https://example.com/docs')
  expect(h.openTab).toHaveBeenCalledExactlyOnceWith('browser', { params: { url: 'https://example.com/docs' } })
  h.sidebarBrowser.mockReturnValue(false)
  web!.handler(new MouseEvent('click', { ctrlKey: true }), 'http://localhost:3000/')
  expect(opened).toHaveBeenCalledExactlyOnceWith('http://localhost:3000/', '_blank', 'noopener,noreferrer')
  expect(h.openTab).toHaveBeenCalledOnce()
  web!.options.hover()
  expect(screen.title).toBe(en['link.hint'])
  web!.options.leave()
  expect(screen.hasAttribute('title')).toBe(false)
})

it('opens file links with Control-click in the side panel at their line, against the terminal directory', () => {
  const h = mount(connected)
  const terminal = fake.terminals[0]!
  terminal.lines = ['error src/app.ts:12:3 here', 'see /etc/hosts']
  const [link] = fileLinks(terminal, 1)
  expect(link!.text).toBe('src/app.ts:12:3')
  link!.activate(new MouseEvent('click'), link!.text)
  expect(h.openResource).not.toHaveBeenCalled()
  link!.activate(new MouseEvent('click', { ctrlKey: true }), link!.text)
  expect(h.fileAddress).toHaveBeenCalledExactlyOnceWith('src/app.ts', '/workspace')
  expect(h.openResource).toHaveBeenCalledExactlyOnceWith('file:/workspace|src/app.ts', { params: { line: 12 } })
  const [hosts] = fileLinks(terminal, 2)
  hosts!.activate(new MouseEvent('click', { ctrlKey: true }), hosts!.text)
  expect(h.openResource).toHaveBeenLastCalledWith('file:/workspace|/etc/hosts', undefined)
  const screen = terminal.textarea!.parentElement!
  hosts!.hover!(new MouseEvent('mouseover'), hosts!.text)
  expect(screen.title).toBe(en['link.hint'])
  hosts!.leave!(new MouseEvent('mouseout'), hosts!.text)
  expect(screen.hasAttribute('title')).toBe(false)
})

it('opens nothing for a file link while the Session execution host is unknown', () => {
  const h = mount(connected)
  const terminal = fake.terminals[0]!
  terminal.lines = ['see /etc/hosts']
  h.fileAddress.mockReturnValue(undefined)
  fileLinks(terminal, 1)[0]!.activate(new MouseEvent('click', { ctrlKey: true }), '/etc/hosts')
  expect(h.fileAddress).toHaveBeenCalledExactlyOnceWith('/etc/hosts', '/workspace')
  expect(h.openResource).not.toHaveBeenCalled()
})

it('follows links with Command on Apple devices, where Control-click opens the context menu', () => {
  const h = mount(connected, en, true)
  const terminal = fake.terminals[0]!
  terminal.lines = ['src/app.ts']
  const [link] = fileLinks(terminal, 1)
  link!.activate(new MouseEvent('click', { ctrlKey: true }), link!.text)
  fake.webLinks[0]!.handler(new MouseEvent('click', { ctrlKey: true }), 'https://example.com')
  expect(h.openResource).not.toHaveBeenCalled()
  expect(h.openTab).not.toHaveBeenCalled()
  link!.activate(new MouseEvent('click', { metaKey: true }), link!.text)
  expect(h.openResource).toHaveBeenCalledExactlyOnceWith('file:/workspace|src/app.ts', undefined)
  link!.hover!(new MouseEvent('mouseover'), link!.text)
  expect(terminal.textarea!.parentElement!.title).toBe(en['link.hintMac'])
})

const finished: TerminalBlock = {
  sequence: 1, startedAt: 1000, command: { text: 'echo hola', truncated: false },
  outcome: { endedAt: 1100, exitCode: 0 }, position: { prompt: 0, output: 1, end: 2 },
}
const running: TerminalBlock = { sequence: 2, startedAt: 2000, position: { prompt: 4, output: 5 } }
const blockSnapshot = (revision: number, changed: readonly TerminalBlock[]): TerminalViewState => ({
  ...connected,
  render: { revision, frame: { type: 'snapshot', writable: true, sequence: 0, info, screen: 'screen', blocks: { changed, oldest: 1 } } },
})
/** Click the mark of one block, as xterm renders it on the prompt row. */
function clickMark(terminal: FakeTerminal, index: number): void {
  fireEvent.click(terminal.decorations[index]!.render(), { clientX: 10, clientY: 20 })
}

it('marks command blocks once their frame is written, follows output updates and steps between their prompts', () => {
  const h = mount(blockSnapshot(1, [finished]))
  const terminal = fake.terminals[0]!
  expect(terminal.options).toHaveProperty('allowProposedApi', true)
  expect(terminal.registerMarker).toHaveBeenCalledExactlyOnceWith(0)
  const mark = terminal.decorations[0]!.render()
  expect(mark.getAttribute('aria-label')).toBe('Succeeded in 0.1 sec')
  expect(mark.dataset.state).toBe('ok')
  Object.assign(terminal.buffer.active, { baseY: 2, cursorY: 3, viewportY: 2 })
  h.update({ ...connected, render: { revision: 2, frame: { type: 'output', sequence: 1, data: 'more', blocks: { changed: [running], oldest: 1 } } } })
  expect(terminal.registerMarker).toHaveBeenLastCalledWith(-1)
  expect(terminal.decorations[1]!.render().getAttribute('aria-label')).toBe(en['block.running'])
  expect(h.steppers.get('tab')!('previous')).toBe(true)
  expect(terminal.scrollToLine).toHaveBeenLastCalledWith(0)
  terminal.buffer.active.viewportY = 0
  expect(h.steppers.get('tab')!('next')).toBe(true)
  expect(terminal.scrollToLine).toHaveBeenLastCalledWith(4)
  h.update({ ...connected, render: { revision: 3, frame: { type: 'output', sequence: 2, data: 'plain' } } })
  expect(terminal.registerMarker).toHaveBeenCalledTimes(2)
  // A snapshot replaces the screen, and with it every mark.
  h.update(blockSnapshot(4, []))
  expect(terminal.decorations.map(decoration => decoration.isDisposed)).toEqual([true, true])
  h.update(connected, false)
  expect(h.steppers.has('tab')).toBe(false)
  h.view.unmount()
  expect(terminal.markers.every(marker => marker.isDisposed)).toBe(true)
})

it('copies a block command from the block and its output from the Host, and reports what could not be copied', async () => {
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    const h = mount(blockSnapshot(1, [finished, running]))
    const terminal = fake.terminals[0]!
    clickMark(terminal, 0)
    terminal.focus.mockClear()
    fireEvent.click(await h.view.findByRole('menuitem', { name: en['block.copyCommand'] }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledExactlyOnceWith('echo hola') })
    expect(h.model.blockText).not.toHaveBeenCalled()
    expect(h.view.queryByRole('menuitem')).toBeNull()
    expect(terminal.focus).toHaveBeenCalledOnce()
    clickMark(terminal, 0)
    fireEvent.click(await h.view.findByRole('menuitem', { name: en['block.copyOutput'] }))
    await waitFor(() => { expect(writeText).toHaveBeenLastCalledWith('hola') })
    expect(h.model.blockText).toHaveBeenCalledExactlyOnceWith(1, 'output')
    expect(h.view.queryByRole('alert')).toBeNull()
    // A block the shell marked without a typed command offers only its output.
    clickMark(terminal, 1)
    expect(h.view.getByRole('menuitem', { name: en['block.copyCommand'] }).hasAttribute('disabled')).toBe(true)
    h.model.blockText.mockResolvedValueOnce(undefined)
    fireEvent.click(h.view.getByRole('menuitem', { name: en['block.copyOutput'] }))
    expect((await h.view.findByRole('alert')).textContent).toBe(en['block.copyFailed'])
    for (const [failure, message] of [[new Error('offline'), 'Terminal error: offline'], ['closed', 'Terminal error: closed']] as const) {
      h.model.blockText.mockRejectedValueOnce(failure)
      clickMark(terminal, 1)
      fireEvent.click(h.view.getByRole('menuitem', { name: en['block.copyOutput'] }))
      await waitFor(() => { expect(h.view.getByRole('alert').textContent).toBe(message) })
    }
    writeText.mockRejectedValueOnce(new Error('denied'))
    clickMark(terminal, 0)
    fireEvent.click(h.view.getByRole('menuitem', { name: en['block.copyCommand'] }))
    await waitFor(() => { expect(h.view.getByRole('alert').textContent).toBe('copy.failed') })
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it.each([
  { name: 'of several lines, whose text holds the continuation prompts', command: { text: 'for f in *; do\n> rm "$f"\n> done', truncated: false } },
  { name: 'the Host kept only in part', command: { text: 'rm -rf build', truncated: true } },
])('does not offer to copy a command $name', async ({ command }) => {
  const h = mount(blockSnapshot(1, [{ ...finished, command }]))
  clickMark(fake.terminals[0]!, 0)
  expect((await h.view.findByRole('menuitem', { name: en['block.copyCommand'] })).hasAttribute('disabled')).toBe(true)
  expect(h.view.getByRole('menuitem', { name: en['block.copyOutput'] }).hasAttribute('disabled')).toBe(false)
})

it('lets only a key bound to a block shortcut leave the emulator, and only over the normal screen', () => {
  const h = mount(connected)
  const terminal = fake.terminals[0]!
  const reached = vi.fn()
  window.addEventListener('keydown', reached)
  try {
    const press = (): boolean => fireEvent.keyDown(terminal.textarea!, { code: 'ArrowUp', ctrlKey: true, shiftKey: true })
    press()
    expect(reached).not.toHaveBeenCalled()
    // The binding is read at each press, so a reassigned key works without reopening the terminal.
    h.isBlockKey.mockImplementation(event => event.code === 'ArrowUp' && event.shiftKey)
    expect(press()).toBe(true)
    expect(reached).toHaveBeenCalledOnce()
    fireEvent.keyDown(terminal.textarea!, { code: 'ArrowUp' })
    expect(reached).toHaveBeenCalledOnce()
    terminal.buffer.active.type = 'alternate'
    press()
    expect(reached).toHaveBeenCalledOnce()
    terminal.buffer.active.type = 'normal'
    expect(terminal.keyHandler!(new KeyboardEvent('keyup', { code: 'ArrowUp', shiftKey: true }))).toBe(true)
  } finally {
    window.removeEventListener('keydown', reached)
  }
})

it('lets the copy failure notice fade', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const h = mount(blockSnapshot(1, [running]))
    h.model.blockText.mockResolvedValueOnce(undefined)
    clickMark(fake.terminals[0]!, 0)
    fireEvent.click(h.view.getByRole('menuitem', { name: en['block.copyOutput'] }))
    await act(async () => { await Promise.resolve() })
    expect(h.view.getByRole('alert').textContent).toBe(en['block.copyFailed'])
    act(() => { vi.advanceTimersByTime(4000) })
    expect(h.view.queryByRole('alert')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('closes the block menu with Escape, giving focus back to the terminal input', async () => {
  const h = mount(blockSnapshot(1, [finished]))
  const terminal = fake.terminals[0]!
  clickMark(terminal, 0)
  fireEvent.keyDown(await h.view.findByRole('menuitem', { name: en['block.copyCommand'] }), { key: 'Escape' })
  await waitFor(() => { expect(h.view.queryByRole('menuitem')).toBeNull() })
  expect(document.activeElement).toBe(terminal.textarea)
  // Before xterm opens it has no input element to focus.
  terminal.textarea = undefined
  clickMark(terminal, 0)
  fireEvent.keyDown(await h.view.findByRole('menuitem', { name: en['block.copyCommand'] }), { key: 'Escape' })
  await waitFor(() => { expect(h.view.queryByRole('menuitem')).toBeNull() })
  clickMark(terminal, 0)
  h.view.unmount()
  expect(document.querySelector('[role="menuitem"]')).toBeNull()
})

it('answers the block menu about its trigger after the screen is gone', async () => {
  const callbacks: (() => void)[] = []
  const NativeObserver = MutationObserver
  vi.stubGlobal('MutationObserver', class extends NativeObserver {
    constructor(callback: MutationCallback) { super(callback); callbacks.push(() => { callback([], this) }) }
  })
  const h = mount(blockSnapshot(1, [finished]))
  callbacks.length = 0
  clickMark(fake.terminals[0]!, 0)
  await h.view.findByRole('menuitem', { name: en['block.copyCommand'] })
  expect(callbacks.length).toBeGreaterThan(0)
  h.view.unmount()
  // The menu watches the page until its passive cleanup, which can run after the screen's own cleanup.
  for (const deliver of callbacks) expect(deliver).not.toThrow()
})

it('releases the search listener and the file links before disposing the emulator', () => {
  const h = mount(connected)
  const terminal = fake.terminals[0]!
  const search = fake.searches[0]!
  h.view.unmount()
  expect(search.disposeResults).toHaveBeenCalledOnce()
  expect(terminal.disposeLinks).toHaveBeenCalledOnce()
  expect(terminal.disposeLinks.mock.invocationCallOrder[0]).toBeLessThan(terminal.dispose.mock.invocationCallOrder[0]!)
})
