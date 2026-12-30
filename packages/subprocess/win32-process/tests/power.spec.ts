import { describe, expect, it, vi } from 'vitest'
import {
  INVALID_HANDLE_VALUE,
  POWER_REQUEST_CONTEXT_SIMPLE_STRING,
  POWER_REQUEST_CONTEXT_VERSION,
  PowerRequestSystemRequired,
} from '../src/abi.ts'
import {
  Win32Error,
  createSystemRequiredRequest,
  releaseSystemRequiredRequest,
} from '../src/index.ts'
import type { NativePtr, PowerRequestBindings, PowerRequestContext } from '../src/index.ts'

const REQUEST = 692n as NativePtr

function unused(): never {
  throw /* plain-error: test double guard for calls the power helpers never make. */ new Error('unexpected Win32 call')
}

/** A binding table whose power-request calls succeed until a test scripts otherwise; every other call fails the test. */
function doubles() {
  const spies = {
    closeHandle: vi.fn<(handle: NativePtr) => number>(() => 1),
    getLastError: vi.fn<() => number>(() => 87),
    powerCreateRequest: vi.fn<(context: PowerRequestContext) => NativePtr | null>(() => REQUEST),
    powerSetRequest: vi.fn<(request: NativePtr, type: number) => number>(() => 1),
    powerClearRequest: vi.fn<(request: NativePtr, type: number) => number>(() => 1),
  }
  const api: PowerRequestBindings = {
    ...spies,
    getFileType: unused,
    uvGetOsfhandle: unused,
    formatMessageW: (_flags, _source, _id, _language, buffer: Buffer) => {
      buffer.write('The parameter is incorrect.', 'utf16le')
      return 'The parameter is incorrect.'.length
    },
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

describe('system-required power requests', () => {
  it('creates a simple-string request and sets it to system required', () => {
    const d = doubles()

    expect(createSystemRequiredRequest(d.api, 'dsh: a session is running')).toBe(REQUEST)
    expect(d.powerCreateRequest).toHaveBeenCalledWith({
      Version: POWER_REQUEST_CONTEXT_VERSION,
      Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
      Reason: { SimpleReasonString: 'dsh: a session is running' },
    })
    expect(d.powerSetRequest).toHaveBeenCalledWith(REQUEST, PowerRequestSystemRequired)
    expect(d.closeHandle).not.toHaveBeenCalled()
  })

  it.each([
    ['INVALID_HANDLE_VALUE', INVALID_HANDLE_VALUE as NativePtr],
    ['NULL', null],
  ])('reports PowerCreateRequest failure when it returns %s', (_label, result) => {
    const d = doubles()
    d.powerCreateRequest.mockReturnValue(result)

    expect(() => createSystemRequiredRequest(d.api, 'reason')).toThrow(expect.objectContaining({
      name: 'Win32Error',
      api: 'PowerCreateRequest',
      win32Code: 87,
    }))
    expect(d.powerSetRequest).not.toHaveBeenCalled()
  })

  it('closes the request and reports PowerSetRequest when setting fails', () => {
    const d = doubles()
    d.powerSetRequest.mockReturnValue(0)
    d.getLastError.mockReturnValue(5)

    expect(() => createSystemRequiredRequest(d.api, 'reason')).toThrow(
      new Win32Error('PowerSetRequest', 5, 'The parameter is incorrect.'),
    )
    expect(d.closeHandle).toHaveBeenCalledWith(REQUEST)
  })

  it('keeps the PowerSetRequest code when closing the failed request also fails', () => {
    const d = doubles()
    d.powerSetRequest.mockReturnValue(0)
    d.closeHandle.mockReturnValue(0)

    expect(() => createSystemRequiredRequest(d.api, 'reason')).toThrow(expect.objectContaining({
      api: 'PowerSetRequest',
      win32Code: 87,
      message: 'PowerSetRequest failed (Win32 87): The parameter is incorrect. (closing the request handle also failed)',
    }))
  })

  it('clears and closes the request on release', () => {
    const d = doubles()

    releaseSystemRequiredRequest(d.api, REQUEST)

    expect(d.powerClearRequest).toHaveBeenCalledWith(REQUEST, PowerRequestSystemRequired)
    expect(d.closeHandle).toHaveBeenCalledWith(REQUEST)
  })

  it('still closes the handle when clearing fails, then reports PowerClearRequest', () => {
    const d = doubles()
    d.powerClearRequest.mockReturnValue(0)
    d.getLastError.mockReturnValue(6)

    expect(() => { releaseSystemRequiredRequest(d.api, REQUEST) }).toThrow(expect.objectContaining({
      api: 'PowerClearRequest',
      win32Code: 6,
    }))
    expect(d.closeHandle).toHaveBeenCalledWith(REQUEST)
  })

  it('reports a CloseHandle failure on release', () => {
    const d = doubles()
    d.closeHandle.mockReturnValue(0)

    expect(() => { releaseSystemRequiredRequest(d.api, REQUEST) }).toThrow(expect.objectContaining({
      api: 'CloseHandle',
      message: 'CloseHandle failed (Win32 87): power request',
    }))
  })
})
