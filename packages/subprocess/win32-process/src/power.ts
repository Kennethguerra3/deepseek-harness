/** Win32 power requests that keep the system out of automatic sleep. */

import * as abi from './abi.ts'
import {
  errorText,
  extendWin32ProcessBindings,
  isNullPtr,
  throwLastError,
  throwWin32,
  type NativePtr,
  type Win32ProcessBindings,
} from './ffi.ts'
import { requireKoffi } from './koffi.ts'
import { closeHandleChecked } from './process.ts'

/** REASON_CONTEXT value that carries a plain reason string. */
export interface PowerRequestContext {
  /** Always {@link abi.POWER_REQUEST_CONTEXT_VERSION}. */
  readonly Version: number
  /** Always {@link abi.POWER_REQUEST_CONTEXT_SIMPLE_STRING}. */
  readonly Flags: number
  /** Reason union with only the simple string member set. */
  readonly Reason: { readonly SimpleReasonString: string }
}

/** Generic Win32 calls plus the power-request family. */
export interface PowerRequestBindings extends Win32ProcessBindings {
  powerCreateRequest(context: PowerRequestContext): NativePtr | null
  powerSetRequest(request: NativePtr, type: number): number
  powerClearRequest(request: NativePtr, type: number): number
}

/**
 * Create a power request and set it to keep the system awake; the display may still turn off.
 * @param api - active binding table.
 * @param reason - text Windows shows in `powercfg /requests`.
 * @returns the request handle the caller must pass to {@link releaseSystemRequiredRequest}.
 */
export function createSystemRequiredRequest(api: PowerRequestBindings, reason: string): NativePtr {
  const request = api.powerCreateRequest({
    Version: abi.POWER_REQUEST_CONTEXT_VERSION,
    Flags: abi.POWER_REQUEST_CONTEXT_SIMPLE_STRING,
    Reason: { SimpleReasonString: reason },
  })
  if (isNullPtr(request) || request === abi.INVALID_HANDLE_VALUE) throwLastError(api, 'PowerCreateRequest')
  if (api.powerSetRequest(request, abi.PowerRequestSystemRequired) !== 0) return request
  const setError = api.getLastError()
  const closed = api.closeHandle(request) !== 0
  throwWin32(
    api,
    'PowerSetRequest',
    setError,
    closed ? undefined : `${errorText(api, setError)} (closing the request handle also failed)`,
  )
}

/**
 * Clear the system-required request and close its handle; closing alone also ends the request.
 * @param api - active binding table.
 * @param request - handle returned by {@link createSystemRequiredRequest}.
 */
export function releaseSystemRequiredRequest(api: PowerRequestBindings, request: NativePtr): void {
  const cleared = api.powerClearRequest(request, abi.PowerRequestSystemRequired) !== 0
  const clearError = cleared ? 0 : api.getLastError()
  closeHandleChecked(api, request, 'power request')
  if (!cleared) throwWin32(api, 'PowerClearRequest', clearError)
}

let cached: PowerRequestBindings | undefined

/* v8 ignore start -- exercised by the native Windows power probe, not by unit tests. */
/**
 * Load the shared process table plus PowerCreateRequest, PowerSetRequest, and PowerClearRequest.
 * @returns cached power-request bindings.
 */
export function loadPowerRequestBindings(): PowerRequestBindings {
  if (cached !== undefined) return cached
  const koffi = requireKoffi()
  const PVOID = koffi.pointer('void')
  const detailed = koffi.struct('DSH_REASON_CONTEXT_DETAILED', {
    LocalizedReasonModule: PVOID, LocalizedReasonId: 'uint32', ReasonStringCount: 'uint32', ReasonStrings: PVOID,
  })
  const reason = koffi.union('DSH_REASON_CONTEXT_REASON', { Detailed: detailed, SimpleReasonString: 'str16' })
  const context = koffi.struct('DSH_REASON_CONTEXT', { Version: 'uint32', Flags: 'uint32', Reason: reason })
  if (koffi.sizeof(context) !== abi.REASON_CONTEXT_SIZE
    || koffi.offsetof(context, 'Reason') !== abi.REASON_CONTEXT_REASON_OFFSET) {
    throw /* plain-error: ABI guard pinned by verify/abi-probe.cpp; only a Koffi layout regression reaches it. */ new Error(
      `REASON_CONTEXT layout mismatch: koffi computed ${koffi.sizeof(context)}, expected ${abi.REASON_CONTEXT_SIZE}`,
    )
  }
  cached = extendWin32ProcessBindings(({ kernel32, bind }) => ({
    powerCreateRequest: bind(kernel32, 'PowerCreateRequest', PVOID, [koffi.pointer(context)]),
    powerSetRequest: bind(kernel32, 'PowerSetRequest', 'int', [PVOID, 'int']),
    powerClearRequest: bind(kernel32, 'PowerClearRequest', 'int', [PVOID, 'int']),
  })) as PowerRequestBindings
  return cached
}
/* v8 ignore stop */
