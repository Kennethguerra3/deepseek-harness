/** The Codex CLI's sign-in status: `login status` reduced to the sign-in method it names. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CODEX_HOME_VARIABLE, CODEX_LOGIN_COMMAND, CODEX_PRODUCT, CODEX_STATUS_ARGS, readCodexStatus, setsCodexHome,
} from '../src/codex.ts'

beforeEach(() => { vi.stubEnv(CODEX_HOME_VARIABLE, undefined) })
afterEach(() => { vi.unstubAllEnvs() })

describe('readCodexStatus', () => {
  it('names the sign-in method from either stream and never quotes the output', () => {
    expect(readCodexStatus({ stdout: 'Logged in using ChatGPT\n', stderr: '', exitCode: 0 }))
      .toEqual({ state: 'signed-in', method: 'subscription' })
    expect(readCodexStatus({ stdout: '', stderr: 'Logged in using an API key - sk-proj-***ABCDE\n', exitCode: 0 }))
      .toEqual({ state: 'signed-in', method: 'api-key' })
    expect(readCodexStatus({ stdout: 'Logged in using a device\n', stderr: '', exitCode: 0 }))
      .toEqual({ state: 'signed-in' })
    expect(readCodexStatus({ stdout: '', stderr: 'Not logged in\n', exitCode: 1 })).toEqual({ state: 'signed-out' })
  })

  it('reads anything it does not recognize as unknown', () => {
    expect(readCodexStatus({ stdout: 'Not logged in\n', stderr: '', exitCode: 0 })).toEqual({ state: 'unknown' })
    expect(readCodexStatus({ stdout: '', stderr: 'Error loading config.toml\n', exitCode: 1 }))
      .toEqual({ state: 'unknown' })
    expect(readCodexStatus({ stdout: 'Logged in using ChatGPT\n', stderr: '', exitCode: null }))
      .toEqual({ state: 'unknown' })
    expect(readCodexStatus({ stdout: 'Login state: fine\n', stderr: '', exitCode: 0 })).toEqual({ state: 'unknown' })
  })
})

describe('the Codex constants', () => {
  it('build only the status form of the login command', () => {
    expect(CODEX_STATUS_ARGS).toEqual(['login', 'status'])
    expect([CODEX_PRODUCT, CODEX_LOGIN_COMMAND, CODEX_HOME_VARIABLE]).toEqual(['Codex', 'codex login', 'CODEX_HOME'])
  })

  it('report a Codex home set by explicit entries or the parent environment, in any letter case', () => {
    expect(setsCodexHome({})).toBe(false)
    expect(setsCodexHome({ CODEX_HOME: '' })).toBe(false)
    expect(setsCodexHome({ codex_home: '/work' })).toBe(true)
    vi.stubEnv(CODEX_HOME_VARIABLE, '/inherited')
    expect(setsCodexHome({})).toBe(true)
  })
})
