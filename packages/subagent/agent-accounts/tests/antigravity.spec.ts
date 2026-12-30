/**
 * The Antigravity CLI's sign-in status: `login --status` reduced to whether, and how, the CLI is signed in; and its quota:
 * `usage` reduced to the share left of each row that names one percentage.
 */

import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_CONFIG_DIR_VARIABLE, ANTIGRAVITY_LOGIN_COMMAND, ANTIGRAVITY_PRODUCT, ANTIGRAVITY_STATUS_ARGS, ANTIGRAVITY_USAGE_ARGS,
  antigravityScriptOnly, readAntigravityQuota, readAntigravityStatus,
} from '../src/antigravity.ts'

const SIGNED_IN = 'Signed in as someone@example.com (Google OAuth).\n'
const SIGNED_OUT = "not signed in; run 'agy login' to sign in\n"

describe('readAntigravityStatus', () => {
  it('classifies a sign-in without any account detail', () => {
    expect(readAntigravityStatus({ stdout: SIGNED_IN, stderr: '', exitCode: 0 })).toEqual({ state: 'signed-in', method: 'subscription' })
    expect(readAntigravityStatus({ stdout: 'Signed in as a@b.c (Workforce).\n', stderr: '', exitCode: 0 })).toEqual({ state: 'signed-in' })
    expect(readAntigravityStatus({ stdout: '', stderr: SIGNED_OUT, exitCode: 1 })).toEqual({ state: 'signed-out' })
  })

  it('reads anything it does not recognize as unknown', () => {
    for (const [stdout, exitCode] of [['Signed in as a@b.c (Google OAuth).', 1], ['not signed in', 0], ['', 0], ['', 1], ['not signed in', null]] as const) {
      expect(readAntigravityStatus({ stdout, stderr: '', exitCode })).toEqual({ state: 'unknown' })
    }
  })
})

describe('readAntigravityQuota', () => {
  const AT = 1_767_000_000_000

  it('takes the one percentage of a row as the share left, and nothing else of the row', () => {
    const stdout = [
      'Signed in as someone@example.com',
      '\u001B[1mModel group      Limit     Left    Resets\u001B[0m',
      'Gemini Pro       daily     85%     in 3h 12m',
      'Gemini Flash     daily     0 %     2026-12-31 08:00',
      'Claude           weekly    12.5%   in 4d',
      'Images           daily     40/50   in 3h',
    ].join('\r\n')
    expect(readAntigravityQuota({ stdout, stderr: '', exitCode: 0 }, AT)).toEqual([
      { window: 'other', used: 0.15, state: 'ok', observedAt: AT },
      { window: 'other', used: 1, state: 'reached', observedAt: AT },
      { window: 'other', used: 0.875, state: 'ok', observedAt: AT },
    ])
  })

  it('reads nothing from a failed command or a row it cannot read without guessing', () => {
    expect(readAntigravityQuota({ stdout: 'Gemini Pro 85%', stderr: '', exitCode: 1 }, AT)).toEqual([])
    expect(readAntigravityQuota({ stdout: 'Gemini Pro 85%', stderr: '', exitCode: null }, AT)).toEqual([])
    for (const row of ['Gemini Pro 85% of 100%', 'Gemini Pro 85% used', 'Gemini Pro 120%', 'Gemini Pro 1234%', 'Gemini Pro 85']) {
      expect(readAntigravityQuota({ stdout: row, stderr: '', exitCode: 0 }, AT)).toEqual([])
    }
    expect(readAntigravityQuota({ stdout: 'usage is not available with a Gemini API key', stderr: '', exitCode: 0 }, AT)).toEqual([])
  })

  it('reads nothing from a row whose percentage may be the share used', () => {
    for (const row of ['Usage: 85%', 'Gemini Pro  consumed 85%', 'Gemini Pro  Utilization 85 %', 'Gemini Pro  85% USED']) {
      expect(readAntigravityQuota({ stdout: row, stderr: '', exitCode: 0 }, AT)).toEqual([])
    }
    // A word that only contains one, such as `unused`, does not count.
    expect(readAntigravityQuota({ stdout: 'Gemini Pro  unused 85%', stderr: '', exitCode: 0 }, AT)).toEqual([
      { window: 'other', used: 0.15, state: 'ok', observedAt: AT },
    ])
  })

  it('keeps at most sixteen rows', () => {
    const stdout = Array.from({ length: 20 }, (_, row) => `Model ${row} ${row}%`).join('\n')
    expect(readAntigravityQuota({ stdout, stderr: '', exitCode: 0 }, AT)).toHaveLength(16)
  })
})

describe('antigravityScriptOnly', () => {
  it('names the executable `agy usage` needs, under a code the registry logs', () => {
    expect(antigravityScriptOnly()).toMatchObject({
      name: 'AgentAccountError', code: 'AGENT_ACCOUNT_SCRIPT_ONLY',
      message: 'agentAccounts: Antigravity is installed only as a script; `agy usage` runs only from agy.exe or agy.com.',
    })
  })
})

describe('the Antigravity constants', () => {
  it('never separate `--status` from the login command', () => {
    expect(ANTIGRAVITY_STATUS_ARGS).toEqual(['login', '--status'])
    expect(ANTIGRAVITY_USAGE_ARGS).toEqual(['usage'])
    expect([ANTIGRAVITY_PRODUCT, ANTIGRAVITY_LOGIN_COMMAND, ANTIGRAVITY_CONFIG_DIR_VARIABLE]).toEqual(['Antigravity', 'agy login', 'HOME'])
  })
})
