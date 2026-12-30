/** Win32 power-request hold over a replaced binding table: no real power request is created by these tests. */
import type { NativePtr, PowerRequestBindings, PowerRequestContext } from '@deepseek-ai/dsh-win32-process'
import { describe, expect, it, vi } from 'vitest'
import { win32Backend } from '../src/win32.ts'

const REQUEST = 692n as NativePtr

function unused(): never {
  throw /* plain-error: test double guard for calls the power backend never makes. */ new Error('unexpected Win32 call')
}

/** A binding table whose power-request calls succeed until a test scripts otherwise; every other call fails the test. */
function doubles() {
  const spies = {
    closeHandle: vi.fn<(handle: NativePtr) => number>(() => 1),
    getLastError: vi.fn<() => number>(() => 5),
    powerCreateRequest: vi.fn<(context: PowerRequestContext) => NativePtr | null>(() => REQUEST),
    powerSetRequest: vi.fn<(request: NativePtr, type: number) => number>(() => 1),
    powerClearRequest: vi.fn<(request: NativePtr, type: number) => number>(() => 1),
  }
  const api: PowerRequestBindings = {
    ...spies,
    getFileType: unused,
    uvGetOsfhandle: unused,
    formatMessageW: () => 0,
    createPipe: unused,
    setHandleInformation: unused,
    createProcessAsUserW: unused,
    createProcessW: unused,
    readFile: unused,
    peekNamedPipe: unused,
    waitForSingleObject: unused,
    getExitCodeProcess: unused,
    createJobObjectW: unused,
    setInformationJobObject: unused,
    queryInformationJobObject: unused,
    assignProcessToJobObject: unused,
    resumeThread: unused,
    terminateProcess: unused,
    terminateJobObject: unused,
    getStdHandle: unused,
  }
  return { api, ...spies }
}

describe('Win32 power-request backend', () => {
  it('holds one system-required request with the reason and releases it once', async () => {
    const d = doubles()
    const backend = win32Backend(() => d.api)
    expect(backend.name).toBe('win32-power-request')

    const lock = await backend.acquire('dsh: a session is running', vi.fn())
    expect(d.powerCreateRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      Reason: { SimpleReasonString: 'dsh: a session is running' },
    }))
    expect(d.powerSetRequest).toHaveBeenCalledExactlyOnceWith(REQUEST, 1)

    await Promise.all([lock.release(), lock.release()])
    await lock.release()
    expect(d.powerClearRequest).toHaveBeenCalledExactlyOnceWith(REQUEST, 1)
    expect(d.closeHandle).toHaveBeenCalledExactlyOnceWith(REQUEST)
  })

  it('reports unbindable power requests as unsupported', async () => {
    const missing = new Error('koffi is not installed')
    const backend = win32Backend(() => { throw missing })
    await expect(backend.acquire('reason', vi.fn())).rejects.toMatchObject({
      name: 'PowerInhibitError', code: 'POWER_INHIBIT_UNSUPPORTED', cause: missing,
    })
  })

  it('passes a refused request through as the Win32 failure', async () => {
    const d = doubles()
    d.powerSetRequest.mockReturnValue(0)
    await expect(win32Backend(() => d.api).acquire('reason', vi.fn())).rejects.toMatchObject({
      name: 'Win32Error', api: 'PowerSetRequest', win32Code: 5,
    })
  })

  it('rejects the release when clearing the request fails', async () => {
    const d = doubles()
    d.powerClearRequest.mockReturnValue(0)
    const lock = await win32Backend(() => d.api).acquire('reason', vi.fn())
    await expect(lock.release()).rejects.toMatchObject({ name: 'Win32Error', api: 'PowerClearRequest' })
    expect(d.closeHandle).toHaveBeenCalledExactlyOnceWith(REQUEST)
  })
})
