/** Claude Code runs as a managed process: the SDK sees its pipes and exit, and its owner can wait for the exit. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { childEnvironment } from '../src/environment.ts'
import { ClaudeCodeProcesses, endProcess, spawnSpec } from '../src/process.ts'
import { fakeSpawner } from './fakes.ts'
import type { SpawnerBehavior } from './fakes.ts'

afterEach(() => { vi.unstubAllEnvs() })

const signal = new AbortController().signal
const request = (extra: Partial<SpawnOptions> = {}): SpawnOptions => ({
  command: 'claude', args: ['--print', '--verbose'], cwd: '/work', env: { PATH: '/bin' }, signal, ...extra,
})

function started(behavior: SpawnerBehavior = {}) {
  const spawner = fakeSpawner(behavior)
  const processes = new ClaudeCodeProcesses(spawner.spawn, 250)
  const handles: SubprocessHandle[] = []
  const start = () => processes.start(request(), (handle) => { handles.push(handle) })
  return { processes, children: spawner.children, handles, start }
}

/** The child environment of `childEnv` in `dsh-subprocess-local` on Windows: entries in order, names without letter case. */
function windowsChildEnv(parent: Record<string, string>, extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  let entries: [string, string | undefined][] = Object.entries(parent)
  for (const [key, value] of Object.entries(extra)) {
    entries = entries.filter(([inherited]) => inherited.toUpperCase() !== key.toUpperCase())
    entries.push([key, value])
  }
  return Object.fromEntries(entries)
}

describe('Claude Code spawn request', () => {
  it('passes the SDK command, directory, signal, and environment, and removes every parent name the SDK left out', () => {
    vi.stubEnv('LLM_CLAUDE_CODE_LEFT_OUT', 'parent')
    vi.stubEnv('LLM_CLAUDE_CODE_KEPT', 'parent')
    const spec = spawnSpec(request({ env: { LLM_CLAUDE_CODE_KEPT: 'sdk', ONLY_SDK: '1' } }), 250)
    expect(spec).toMatchObject({
      argv: ['claude', '--print', '--verbose'], cwd: '/work', graceMs: 250, signal,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
    })
    expect(spec.env).toMatchObject({ LLM_CLAUDE_CODE_KEPT: 'sdk', ONLY_SDK: '1' })
    expect(spec.env).toHaveProperty('LLM_CLAUDE_CODE_LEFT_OUT', undefined)
  })

  it('keeps a forced value on Windows when the parent sets the same name in another letter case', () => {
    vi.stubEnv('Claude_Code_Disable_Attachments', '')
    vi.stubEnv('Anthropic_Base_Url', 'https://proxy.example')
    const spec = spawnSpec(request({ env: childEnvironment({}) }), 250)
    expect(spec.env).toHaveProperty('Claude_Code_Disable_Attachments', undefined)
    const child = windowsChildEnv(scrubbedParentEnv(), spec.env ?? {})
    const values = (name: string) => Object.entries(child).filter(([key]) => key.toUpperCase() === name).map(([, value]) => value)
    expect(values('CLAUDE_CODE_DISABLE_ATTACHMENTS')).toEqual(['1'])
    expect(values('ANTHROPIC_BASE_URL')).toEqual([undefined])
  })

  it('refuses a request without a working directory', () => {
    const { cwd: _cwd, ...withoutDirectory } = request()
    expect(() => spawnSpec(withoutDirectory, 250)).toThrow(expect.objectContaining({ code: 'TRANSPORT' }))
    expect(() => spawnSpec(request({ cwd: '' }), 250)).toThrow(expect.objectContaining({ code: 'TRANSPORT' }))
  })
})

describe('Claude Code managed process', () => {
  it('gives the SDK the pipes and reports the exit once', () => {
    const { children, handles, start } = started()
    const process = start()
    expect(handles).toEqual([children[0]?.handle])
    expect(process.stdin).toBe(children[0]?.handle.stdin)
    expect(process.stdout).toBe(children[0]?.handle.stdout)
    expect([process.killed, process.exitCode, process.signalCode]).toEqual([false, null, null])
  })

  it('emits exit to persistent, one-shot, and removed listeners as the SDK expects', async () => {
    const { children, start } = started()
    const process = start()
    const seen: string[] = []
    const removed = (): void => { seen.push('removed') }
    process.on('exit', (code, signalName) => { seen.push(`on ${String(code)} ${String(signalName)}`) })
    process.once('exit', () => { seen.push('once') })
    process.on('exit', removed)
    process.off('exit', removed)
    children[0]?.exit({ exitCode: 3, signal: null })
    await children[0]?.handle.done
    await Promise.resolve()
    expect(seen).toEqual(['on 3 null', 'once'])
    expect([process.exitCode, process.signalCode]).toEqual([3, null])
    expect(process.kill('SIGTERM')).toBe(false)
  })

  it('routes one termination request to the process owner', async () => {
    const { children, start } = started()
    const process = start()
    expect(process.kill('SIGTERM')).toBe(true)
    expect(process.kill('SIGKILL')).toBe(false)
    expect(process.killed).toBe(true)
    expect(children[0]?.terminated).toBe(1)
    await children[0]?.handle.done
    await Promise.resolve()
    expect(process.signalCode).toBe('SIGTERM')
  })

  it('reports a process that failed to run as an error event, with or without a listener', async () => {
    const { children, start } = started()
    const silent = start()
    const heard = start()
    const errors: Error[] = []
    heard.on('error', (error: Error) => { errors.push(error) })
    const failure = new Error('spawn ENOENT')
    children[0]?.fail('not an error')
    children[1]?.fail(failure)
    await children[1]?.handle.waitForExit()
    await Promise.resolve()
    expect(errors).toEqual([failure])
    expect(silent.exitCode).toBeNull()
    const text = start()
    const texts: string[] = []
    text.on('error', (error: Error) => { texts.push(error.message) })
    children[2]?.fail('plain text')
    await children[2]?.handle.waitForExit()
    await Promise.resolve()
    expect(texts).toEqual(['plain text'])
  })

  it('ends a process that came without pipes and fails the start', () => {
    const { children, handles, start } = started({ withoutPipes: true })
    expect(start).toThrow(expect.objectContaining({ code: 'TRANSPORT' }))
    expect(children[0]?.terminated).toBe(1)
    expect(handles).toHaveLength(1)
  })

  it('quiesces by ending every process still running and waiting for each exit', async () => {
    const { processes, children, start } = started({ exitOnTerminate: false })
    start()
    start()
    children[0]?.exit()
    await children[0]?.handle.waitForExit()
    await Promise.resolve()
    let quiet = false
    const quiescing = processes.quiesce().then(() => { quiet = true })
    await Promise.resolve()
    await Promise.resolve()
    expect([children[0]?.terminated, children[1]?.terminated]).toEqual([0, 1])
    expect(quiet).toBe(false)
    children[1]?.exit()
    await quiescing
    expect(quiet).toBe(true)
    await processes.quiesce()
    expect(children[1]?.terminated).toBe(1)
  })

  it('starts no process once quiescing began', async () => {
    const { processes, children, handles, start } = started({ exitOnTerminate: false })
    start()
    const quiescing = processes.quiesce()
    expect(start).toThrow(expect.objectContaining({ code: 'ABORTED' }))
    children[0]?.exit()
    await quiescing
    expect(start).toThrow(expect.objectContaining({ code: 'ABORTED' }))
    expect([children.length, handles.length]).toEqual([1, 1])
  })

  it('quiesces even when a process can no longer be observed, and ends one process on request', async () => {
    const unobservable = started({ waitError: new Error('lost') })
    unobservable.start()
    await expect(unobservable.processes.quiesce()).resolves.toBeUndefined()
    await expect(endProcess(unobservable.children[0]?.handle as SubprocessHandle)).rejects.toThrow('lost')
    const { children, start } = started()
    start()
    await endProcess(children[0]?.handle as SubprocessHandle)
    expect(children[0]?.terminated).toBe(1)
  })
})
