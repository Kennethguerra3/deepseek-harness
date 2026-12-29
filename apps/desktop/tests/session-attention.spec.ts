import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopSessionAttention } from '../src/session-attention.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { resolveDesktopLocale } from '../src/locale.ts'

const native = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const notices: Notice[] = []
  const handlers = new Map<string, (event: Electron.IpcMainInvokeEvent, request: unknown) => void>()
  class Notice extends EventEmitter {
    static isSupported = vi.fn(() => true)
    static showFailure = false
    static closeFailure = false
    show = vi.fn(() => {
      if (!Notice.showFailure) return
      Notice.showFailure = false
      throw new Error('denied')
    })
    close = vi.fn(() => {
      if (Notice.closeFailure) throw new Error('gone')
    })
    constructor(readonly options: { title: string; body: string }) { super(); notices.push(this) }
  }
  return { notices, handlers, Notice, dock: { bounce: vi.fn(() => 7), cancelBounce: vi.fn() },
    ipcMain: { handle: vi.fn((channel: string, handler: (event: Electron.IpcMainInvokeEvent, request: unknown) => void) => {
      handlers.set(channel, handler)
    }), removeHandler: vi.fn((channel: string) => { handlers.delete(channel) }) } }
})
vi.mock('electron', () => ({ Notification: native.Notice, app: { dock: native.dock }, ipcMain: native.ipcMain }))

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  dispose = undefined
  native.notices.length = 0
  native.handlers.clear()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  native.Notice.isSupported.mockReturnValue(true)
  native.Notice.showFailure = false
  native.Notice.closeFailure = false
})

function fakeWindow() {
  return Object.assign(new EventEmitter(), { focused: false, destroyed: false,
    isFocused() { return this.focused }, isDestroyed() { return this.destroyed },
    flashFrame: vi.fn(), webContents: { send: vi.fn(), mainFrame: { url: 'dsh-app://app/' } },
  })
}

function setup(platform = 'win32') {
  const window = fakeWindow()
  const ownedSender: object = window.webContents
  const owner = vi.fn((event: IpcMainInvokeEvent): BrowserWindow => {
    if (event.sender !== ownedSender) throw new Error('dsh desktop: rejected IPC from an unowned renderer')
    return window as never
  })
  const activate = vi.fn((): BrowserWindow | undefined => window as never)
  const attention = new DesktopSessionAttention(() => resolveDesktopLocale('en'), activate, platform)
  dispose = attention.install(owner)
  const event = { senderFrame: window.webContents.mainFrame, sender: window.webContents } as never as IpcMainInvokeEvent
  const invoke = (value: unknown, from: IpcMainInvokeEvent = event) => {
    native.handlers.get(DESKTOP_IPC.sessionAttentionNotify)!(from, value)
  }
  const notify = (sessionId: string, kind = 'completed', title = 'Task') => { invoke({ kind, sessionId, title }) }
  return { window, owner, activate, attention, event, invoke, notify }
}

it('rejects requests the owner refuses and invalid renderer data before native presentation', () => {
  const b = setup()
  expect(() => { b.invoke({ kind: 'completed', sessionId: 's1', title: 'Task' },
    { ...b.event, sender: {} } as IpcMainInvokeEvent) }).toThrow('unowned renderer')
  for (const value of [null, 'text', { kind: 'other', sessionId: 's1', title: 'Task' }, { sessionId: 's1', title: 'Task' },
    { kind: 'completed', sessionId: 3, title: 'Task' }, { kind: 'completed', sessionId: '', title: 'Task' },
    { kind: 'completed', sessionId: 's'.repeat(257), title: 'Task' }, { kind: 'completed', sessionId: 's1', title: 4 },
    { kind: 'completed', sessionId: 's1', title: ' \n\t ' }, { kind: 'toString', sessionId: 's1', title: 'Task' }]) {
    expect(() => { b.invoke(value) }).toThrow('invalid attention request')
  }
  expect(native.notices).toHaveLength(0)
  b.notify('s'.repeat(256))
  expect(native.notices).toHaveLength(1)
})

it('trims titles, cuts them by code point, and localizes every transition', () => {
  const b = setup()
  b.notify('s1', 'completed', `  ${'x'.repeat(99)}😀tail  `)
  b.notify('s2', 'failed')
  b.notify('s3', 'needs-input', '  Question  ')
  expect(native.notices.map(notice => notice.options)).toEqual([
    { title: `${'x'.repeat(99)}😀`, body: 'Session completed.' },
    { title: 'Task', body: 'Session failed.' },
    { title: 'Question', body: 'Session needs your input.' },
  ])
})

it('skips a repeated kind, replaces another kind, and opens the Session in the activated window', () => {
  const b = setup()
  b.notify('s1')
  b.notify('s1')
  expect(native.notices).toHaveLength(1)
  b.notify('s1', 'failed')
  expect(native.notices[0]!.close).toHaveBeenCalledOnce()
  expect(native.notices).toHaveLength(2)
  native.notices[0]!.emit('click')
  expect(b.activate).not.toHaveBeenCalled()
  native.notices[1]!.emit('click')
  expect(b.activate).toHaveBeenCalledOnce()
  expect(b.window.webContents.send).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.sessionAttentionOpen, 's1')
  expect(b.window.flashFrame).toHaveBeenLastCalledWith(false)
})

it('does not open the Session when the focus policy activates another window or none', () => {
  const b = setup()
  const welcome = fakeWindow()
  b.notify('s1')
  b.activate.mockReturnValueOnce(undefined)
  native.notices[0]!.emit('click')
  b.notify('s2')
  b.activate.mockReturnValueOnce(welcome as never)
  native.notices[1]!.emit('click')
  b.notify('s3')
  b.window.destroyed = true
  native.notices[2]!.emit('click')
  expect(b.activate).toHaveBeenCalledTimes(3)
  expect(b.window.webContents.send).not.toHaveBeenCalled()
  expect(welcome.webContents.send).not.toHaveBeenCalled()
})

it('reports a focus policy failure on click', () => {
  const b = setup()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  b.notify('s1')
  b.activate.mockImplementationOnce(() => { throw new Error('policy failed') })
  native.notices[0]!.emit('click')
  expect(warning).toHaveBeenCalledWith('desktop session: could not open notification', expect.any(Error))
  expect(b.window.webContents.send).not.toHaveBeenCalled()
})

it('keeps a timed-out Windows toast until click and forgets a dismissed or failed one', () => {
  const b = setup()
  b.notify('s1')
  native.notices[0]!.emit('close', { reason: 'timedOut' })
  native.notices[0]!.emit('click')
  expect(b.window.webContents.send).toHaveBeenCalledWith(DESKTOP_IPC.sessionAttentionOpen, 's1')

  b.notify('s2')
  native.notices[1]!.emit('close', { reason: 'timedOut' })
  native.notices[1]!.emit('close', { reason: 'userCanceled' })
  expect(native.notices[1]!.listenerCount('click')).toBe(0)
  b.notify('s2')
  expect(native.notices).toHaveLength(3)

  native.notices[2]!.emit('failed', {}, 'denied')
  b.notify('s2')
  expect(native.notices).toHaveLength(4)
})

it('forgets a closed reminder outside Windows whatever the reason', () => {
  const b = setup('darwin')
  b.notify('s1')
  native.notices[0]!.emit('close', { reason: 'timedOut' })
  b.notify('s1')
  expect(native.notices).toHaveLength(2)
  expect(native.dock.bounce).toHaveBeenCalledOnce()
})

it('closes the oldest reminder past the live limit', () => {
  const b = setup()
  for (let index = 0; index < 9; index++) b.notify(`s${String(index)}`)
  expect(native.notices[0]!.close).toHaveBeenCalledOnce()
  expect(native.notices.slice(1).every(notice => notice.close.mock.calls.length === 0)).toBe(true)
  b.notify('s0')
  expect(native.notices[1]!.close).toHaveBeenCalledOnce()
  expect(native.notices).toHaveLength(10)
})

it('clears reminders and Dock attention on focus, and skips a focused window or missing support', () => {
  const b = setup('darwin')
  b.notify('s1', 'needs-input')
  b.notify('s2')
  expect(native.dock.bounce).toHaveBeenCalledOnce()
  b.window.emit('focus')
  expect(native.notices.map(notice => notice.close.mock.calls.length)).toEqual([1, 1])
  expect(native.dock.cancelBounce).toHaveBeenCalledWith(7)
  expect(b.window.flashFrame).not.toHaveBeenCalled()
  native.Notice.isSupported.mockReturnValue(false)
  b.notify('s1')
  expect(native.notices).toHaveLength(2)
  expect(native.dock.bounce).toHaveBeenCalledTimes(2)
  b.window.focused = true
  b.notify('s3')
  expect(native.dock.bounce).toHaveBeenCalledTimes(2)
})

it('requests no native attention on Linux', () => {
  const b = setup('linux')
  b.notify('s1')
  b.window.emit('focus')
  expect(native.notices[0]!.close).toHaveBeenCalledOnce()
  expect(b.window.flashFrame).not.toHaveBeenCalled()
  expect(native.dock.bounce).not.toHaveBeenCalled()
  expect(native.dock.cancelBounce).not.toHaveBeenCalled()
})

it('clears reminders when the window closes', () => {
  const b = setup()
  b.notify('s1')
  b.window.destroyed = true
  b.window.emit('closed')
  expect(native.notices[0]!.close).toHaveBeenCalledOnce()
  expect(b.window.flashFrame).toHaveBeenCalledExactlyOnceWith(true)
  expect(b.window.listenerCount('focus')).toBe(0)
  expect(b.window.listenerCount('closed')).toBe(0)
})

it('moves reminders to a new primary window', () => {
  const b = setup()
  const next = fakeWindow()
  b.notify('s1')
  b.attention.notify(next as never, { kind: 'completed', sessionId: 's2', title: 'Task' })
  expect(native.notices[0]!.close).toHaveBeenCalledOnce()
  expect(b.window.flashFrame).toHaveBeenLastCalledWith(false)
  expect(b.window.listenerCount('focus')).toBe(0)
  expect(next.listenerCount('focus')).toBe(1)
  expect(next.flashFrame).toHaveBeenCalledExactlyOnceWith(true)
  next.emit('focus')
  expect(native.notices[1]!.close).toHaveBeenCalledOnce()
})

it('keeps presenting when native attention or closing throws', () => {
  const b = setup()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  b.window.flashFrame.mockImplementation(() => { throw new Error('no taskbar') })
  b.notify('s1')
  expect(native.notices).toHaveLength(1)
  native.Notice.closeFailure = true
  b.window.emit('focus')
  expect(warning.mock.calls).toEqual([
    ['desktop session: attention unavailable', expect.any(Error)],
    ['desktop session: could not close notification', expect.any(Error)],
    ['desktop session: could not clear attention', expect.any(Error)],
  ])
})

it('retries a reminder after native presentation fails', () => {
  const b = setup()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  native.Notice.showFailure = true
  b.notify('s1')
  b.notify('s1')
  expect(native.notices).toHaveLength(2)
  expect(warning).toHaveBeenCalledWith('desktop session: notification unavailable', expect.any(Error))
})

it('removes the IPC handler and live reminders when disposed', () => {
  const b = setup()
  b.notify('s1')
  dispose?.()
  dispose = undefined
  expect(native.ipcMain.removeHandler).toHaveBeenCalledWith(DESKTOP_IPC.sessionAttentionNotify)
  expect(native.handlers.has(DESKTOP_IPC.sessionAttentionNotify)).toBe(false)
  expect(native.notices[0]!.close).toHaveBeenCalledOnce()
  expect(b.window.listenerCount('focus')).toBe(0)
})
