/** Sleep hold held by a Win32 system-required power request. @module */

import { PowerInhibitError, type PowerInhibitBackend } from '@deepseek-ai/dsh-power-inhibit'
import {
  createSystemRequiredRequest,
  loadPowerRequestBindings,
  releaseSystemRequiredRequest,
  type PowerRequestBindings,
} from '@deepseek-ai/dsh-win32-process'

function bindings(load: () => PowerRequestBindings): PowerRequestBindings {
  try {
    return load()
  } catch (error) {
    throw new PowerInhibitError(
      'power-inhibit-native: Windows power requests are unavailable because kernel32 could not be bound',
      'POWER_INHIBIT_UNSUPPORTED', { cause: error },
    )
  }
}

/**
 * Hold the computer awake with `PowerCreateRequest` and `PowerSetRequest(PowerRequestSystemRequired)`. The display may
 * still turn off, and Windows ends the request when dsh exits.
 * @param load - binding loader; tests replace it.
 * @returns backend whose hold is one power request.
 */
export function win32Backend(load: () => PowerRequestBindings = loadPowerRequestBindings): PowerInhibitBackend {
  return {
    name: 'win32-power-request',
    // The Win32 calls are synchronous; running them in a reaction turns their failures into rejections.
    acquire: reason => Promise.resolve().then(() => {
      const api = bindings(load)
      const request = createSystemRequiredRequest(api, reason)
      let held = true
      return {
        release: () => Promise.resolve().then(() => {
          if (!held) return
          held = false
          releaseSystemRequiredRequest(api, request)
        }),
      }
    }),
  }
}
