/** Startup-script selection, and the marks real shells emit with it where one is installed. */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subprocess'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { describe, expect, it } from 'vitest'
import { BASH_SCRIPT, PWSH_SCRIPT, shellIntegration } from '../src/shell-integration.ts'
import { shellKind } from '../src/shells.ts'

/** A bash on PATH that is 4.4 or later and inherits the environment, which excludes the WSL launcher. */
function supportedBash(): boolean {
  const probe = spawnSync('bash', ['-c', 'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]} ${DSH_PROBE-}"'], {
    encoding: 'utf8', env: { ...process.env, DSH_PROBE: 'inherited' }, timeout: 10_000,
  })
  const [major, minor, inherited] = (probe.stdout ?? '').trim().split(' ')
  const version = Number(major) * 100 + Number(minor)
  return probe.status === 0 && inherited === 'inherited' && version >= 404
}

describe('shellIntegration', () => {
  it.each([
    'pwsh', 'powershell', '/usr/bin/pwsh', 'C:\\Program Files\\PowerShell\\7\\PWSH.EXE',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ])('encodes the PowerShell script for %s with exactly -NoLogo', (path) => {
    const launch = shellIntegration({ path, name: 'PowerShell', args: ['-NoLogo'] })
    expect(launch?.args.slice(0, 3)).toEqual(['-NoLogo', '-NoExit', '-EncodedCommand'])
    expect(launch?.args).toHaveLength(4)
    expect(Buffer.from(launch?.args[3] ?? '', 'base64').toString('utf16le')).toBe(PWSH_SCRIPT)
    expect(launch?.env).toEqual({})
  })

  it.each(['bash', '/bin/bash', 'C:\\Program Files\\Git\\bin\\BASH.exe'])('evaluates the bash script from PROMPT_COMMAND for %s with exactly -i', (path) => {
    expect(shellIntegration({ path, name: 'bash', args: ['-i'] })).toEqual({
      args: ['-i'], env: { DSH_SHELL_INTEGRATION: BASH_SCRIPT, PROMPT_COMMAND: 'eval "$DSH_SHELL_INTEGRATION"' },
    })
  })

  it.each([
    { path: 'pwsh', args: [] }, { path: 'pwsh', args: ['-NoLogo', '-NoProfile'] }, { path: 'powershell.exe', args: ['-nologo'] },
    { path: 'bash', args: ['--noprofile', '--norc', '-i'] }, { path: 'bash', args: [] }, { path: 'bash', args: ['-l'] },
    { path: '/bin/zsh', args: ['-i'] }, { path: 'fish', args: ['-i'] }, { path: 'cmd.exe', args: [] }, { path: '/bin/sh', args: ['-i'] },
  ])('leaves $path with $args unchanged', ({ path, args }) => {
    expect(shellIntegration({ path, name: path, args })).toBeUndefined()
  })

  it('names shells by executable, ignoring directory, case and .exe', () => {
    expect(shellKind('C:\\Tools\\PWSH.EXE')).toBe('pwsh')
    expect(shellKind('/usr/bin/bash')).toBe('bash')
  })
})

/**
 * Run a real interactive bash with the integration environment and the given startup file, and return all its output.
 * The startup file replaces the person's own, and an empty HISTFILE keeps the typed commands out of ~/.bash_history.
 */
async function runBash(rc: string, input: string, extra: NodeJS.ProcessEnv = {}): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-shell-integration-'))
  try {
    await writeFile(join(cwd, 'rc'), rc)
    const launch = shellIntegration({ path: 'bash', name: 'bash', args: ['-i'] })
    const env = { ...process.env, ...launch?.env, PS1: '$ ', HISTFILE: '', ...extra }
    const child = spawn('bash', ['--noprofile', '--rcfile', 'rc', '-i'], { cwd, env, stdio: 'pipe' })
    let output = ''
    child.stdout.on('data', (data: Buffer) => { output += data.toString('utf8') })
    child.stderr.on('data', (data: Buffer) => { output += data.toString('utf8') })
    const closed = new Promise<void>((resolve) => { child.on('close', () => { resolve() }) })
    child.stdin.end(input)
    await closed
    return output
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

describe.skipIf(!supportedBash())('BASH_SCRIPT in a real interactive bash', () => {
  it('emits prompt, command, exit and directory marks', async () => {
    const output = await runBash('', 'echo hi\nfalse\ndeclare -p PROMPT_COMMAND DSH_SHELL_INTEGRATION\nexit\n')
    for (const mark of ['\x1b]133;A\x07', '133;B', '\x1b]133;C\x07', '\x1b]133;D;0\x07', '\x1b]133;D;1\x07']) expect(output).toContain(mark)
    expect(output).toMatch(/\x1b\]7;file:\/\/[^\x07]+\x07/u)
    // Neither variable reaches child processes.
    expect(output).toContain('declare -- PROMPT_COMMAND="__dsh_si_precmd"')
    expect(output).toContain('declare -- DSH_SHELL_INTEGRATION="__dsh_si_precmd"')
  }, 30_000)

  it('keeps marking commands when the startup file saves PROMPT_COMMAND and runs the copy from its own hook', async () => {
    const rc = 'saved=$PROMPT_COMMAND\nown_hook() { local status=$?; (exit "$status"); eval "$saved"; }\nPROMPT_COMMAND=own_hook\n'
    const output = await runBash(rc, 'true\nfalse\n(exit 7)\nexit\n')
    expect(output.match(/\x1b\]133;(?:C|D;\d+)\x07/gu)).toEqual([
      '\x1b]133;C\x07', '\x1b]133;D;0\x07', '\x1b]133;C\x07', '\x1b]133;D;1\x07', '\x1b]133;C\x07', '\x1b]133;D;7\x07', '\x1b]133;C\x07',
    ])
  }, 30_000)

  it('installs under a startup file that makes unset variables an error', async () => {
    const output = await runBash("PS1='$ '\nunset PS0 MSYSTEM HOSTNAME\nset -u\n", 'false\nexit\n')
    expect(output).not.toContain('unbound variable')
    expect(output.match(/\x1b\]133;(?:C|D;\d+)\x07/gu)).toEqual(['\x1b]133;C\x07', '\x1b]133;D;1\x07', '\x1b]133;C\x07'])
  }, 30_000)

  it('runs a saved copy of its entry under nounset when it installs nothing', async () => {
    const rc = 'set -u\nsaved=$PROMPT_COMMAND\nunset PROMPT_COMMAND\nPS1=\'$(echo own-prompt)$ \'\nown_hook() { eval "$saved"; }\nown_hook\nown_hook\n'
    const output = await runBash(rc, 'exit\n', { __dsh_si: '1' })
    expect(output).toContain('own-prompt')
    expect(output).not.toContain('unbound variable')
    expect(output).not.toContain('133;')
  }, 30_000)

  it.each([
    { name: 'before', rc: 'PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND; }echo own-hook"\n' },
    { name: 'after', rc: 'PROMPT_COMMAND="echo own-hook; $PROMPT_COMMAND"\n' },
  ])('leaves a valid PROMPT_COMMAND when it installs nothing and its entry comes $name another command', async ({ rc }) => {
    // A shell already marked as integrated takes the branch that bash older than 4.4 takes.
    const output = await runBash(rc, 'echo one\nexit\n', { __dsh_si: '1' })
    expect(output).not.toContain('syntax error')
    expect(output).not.toContain('133;')
    expect(output.match(/^own-hook\r?$/gmu)).toHaveLength(2)
  }, 30_000)
})

it.skipIf(process.platform !== 'win32')('makes a real Windows PowerShell console emit command, exit and directory marks', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-shell-integration-'))
  const ctx = new Context()
  const runtime = await ctx.plugin(LocalSubprocessRuntime)
  try {
    const launch = shellIntegration({ path: 'powershell.exe', name: 'Windows PowerShell', args: ['-NoLogo'] })
    expect(launch?.args.slice(0, 3)).toEqual(['-NoLogo', '-NoExit', '-EncodedCommand'])
    // -NoProfile keeps the person's profile out of the test; the encoded script still wraps the default prompt.
    // The first line keeps the typed commands out of the person's PSReadLine history file.
    const script = `try { Set-PSReadLineOption -HistorySaveStyle SaveNothing } catch {}\n${PWSH_SCRIPT}`
    // terminate() returns on the console's exit event and fails when graceMs passes first. Closing the console took
    // 61-88 ms on an idle machine, so the grace has the budget of the other waits here, not a value near that time.
    const handle = await ctx.subprocess.spawnTerminal({
      argv: ['powershell.exe', '-NoProfile', '-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      cwd, rows: 24, cols: 120, terminalType: 'xterm-256color', graceMs: 30_000, env: {},
    })
    let output = ''
    handle.output.on('data', (data: Buffer) => { output += data.toString('utf8') })
    try {
      await expect.poll(() => output, { timeout: 30_000 }).toContain('\x1b]133;B\x07')
      await handle.write('cmd /c exit 3\r')
      await expect.poll(() => output, { timeout: 30_000 }).toContain('\x1b]133;D;3\x07')
      await handle.write('echo hola\r')
      await expect.poll(() => output, { timeout: 30_000 }).toMatch(/hola[\s\S]*\x1b\]133;D;0\x07/u)
      expect(output).toContain('\x1b]133;C\x07')
      expect(output).toMatch(/\x1b\]7;file:\/\/\/[A-Za-z]:/u)
    } finally { await handle.terminate() }
  } finally {
    await runtime.dispose()
    await ctx.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  }
}, 90_000)
