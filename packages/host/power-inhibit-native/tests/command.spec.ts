/**
 * Helper-process holds: the exact macOS and Linux command lines, each helper started by an absolute path and never
 * looked up through an empty or relative `PATH` entry, ending the helper on release, a missing helper as unsupported,
 * and a helper that exits on its own as a lost hold. Real `node` children pin the local spawn wiring.
 */
import { EventEmitter } from 'node:events'
import { dirname } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  caffeinateCommand,
  commandBackend,
  isExecutableFile,
  systemdInhibitCommand,
  type ExecutableCheck,
  type InhibitCommand,
  type InhibitorProcess,
} from '../src/command.ts'

/** Helper process the test drives by emitting its events. */
class FakeHelper extends EventEmitter implements InhibitorProcess {
  readonly kill = vi.fn((): boolean => true)
}

const SLEEPER: InhibitCommand = { name: 'sleeper', locate: async () => '/usr/bin/sleeper', args: reason => ['--why', reason] }

/** Acquire through a fake starter and resolve once the backend started the helper. */
async function started(command: InhibitCommand = SLEEPER) {
  const helper = new FakeHelper()
  const spawned = Promise.withResolvers<undefined>()
  const start = vi.fn((_command: string, _args: string[]) => {
    spawned.resolve(undefined)
    return helper
  })
  const lost = vi.fn<(cause: Error) => void>()
  const acquiring = commandBackend(command, start).acquire('dsh: a session is running', lost)
  await spawned.promise
  return { helper, start, lost, acquiring }
}

describe('helper commands', () => {
  it('runs caffeinate from /usr/bin against the dsh process', async () => {
    const command = caffeinateCommand(4242)
    expect([command.name, await command.locate(), ...command.args('ignored')])
      .toEqual(['caffeinate', '/usr/bin/caffeinate', '-i', '-s', '-w', '4242'])
  })

  it('runs systemd-inhibit from the first absolute PATH folder that holds it, with a sleep block held by cat', async () => {
    const check = vi.fn<ExecutableCheck>(async file => file !== '/opt/missing/systemd-inhibit')
    const command = systemdInhibitCommand({ PATH: '/opt/missing:/usr/bin:/bin' }, check)
    expect([command.name, await command.locate(), ...command.args('dsh: a session is running')]).toEqual([
      'systemd-inhibit', '/usr/bin/systemd-inhibit',
      '--what=sleep', '--who=dsh', '--why=dsh: a session is running', '--mode=block', 'cat',
    ])
    expect(check.mock.calls).toEqual([['/opt/missing/systemd-inhibit'], ['/usr/bin/systemd-inhibit']])
  })

  it('never looks systemd-inhibit up in empty or relative PATH entries, which name the folder dsh runs in', async () => {
    const check = vi.fn<ExecutableCheck>(async () => true)
    expect(await systemdInhibitCommand({ PATH: ':.:bin:./tools:' }, check).locate()).toBeUndefined()
    expect(await systemdInhibitCommand({}, check).locate()).toBeUndefined()
    expect(check).not.toHaveBeenCalled()

    expect(await systemdInhibitCommand({ PATH: '.:bin::/usr/bin' }, check).locate()).toBe('/usr/bin/systemd-inhibit')
    expect(check).toHaveBeenCalledExactlyOnceWith('/usr/bin/systemd-inhibit')
  })

  it('skips a PATH candidate the file system cannot read', async () => {
    const check = vi.fn<ExecutableCheck>(async (file) => {
      if (file.startsWith('/denied/')) throw Object.assign(new Error(`stat ${file} EACCES`), { code: 'EACCES' })
      return true
    })
    expect(await systemdInhibitCommand({ PATH: '/denied:/usr/bin' }, check).locate()).toBe('/usr/bin/systemd-inhibit')
    expect(await systemdInhibitCommand({ PATH: '/dsh-power-inhibit-missing-folder' }).locate()).toBeUndefined()
  })

  it('accepts only an executable regular file', async () => {
    expect(await isExecutableFile(process.execPath)).toBe(true)
    expect(await isExecutableFile(dirname(process.execPath))).toBe(false)
    await expect(isExecutableFile(`${process.execPath}.dsh-missing`)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('helper-process backend', () => {
  it('starts caffeinate and systemd-inhibit by their absolute paths', async () => {
    const mac = await started(caffeinateCommand(4242))
    expect(mac.start).toHaveBeenCalledExactlyOnceWith('/usr/bin/caffeinate', ['-i', '-s', '-w', '4242'])
    const linux = await started(systemdInhibitCommand({ PATH: 'bin:/usr/bin' }, async () => true))
    expect(linux.start).toHaveBeenCalledExactlyOnceWith('/usr/bin/systemd-inhibit', [
      '--what=sleep', '--who=dsh', '--why=dsh: a session is running', '--mode=block', 'cat',
    ])
  })

  it('reports a helper it cannot find as unsupported without starting a process', async () => {
    const start = vi.fn((_command: string, _args: string[]) => new FakeHelper())
    const backend = commandBackend(systemdInhibitCommand({ PATH: ':.:bin' }, async () => true), start)
    await expect(backend.acquire('reason', vi.fn())).rejects.toMatchObject({
      name: 'PowerInhibitError', code: 'POWER_INHIBIT_UNSUPPORTED', message: 'systemd-inhibit is not installed',
    })
    expect(start).not.toHaveBeenCalled()
  })

  it('holds once the helper starts and ends it on release', async () => {
    const { helper, start, lost, acquiring } = await started()
    expect(start).toHaveBeenCalledExactlyOnceWith('/usr/bin/sleeper', ['--why', 'dsh: a session is running'])
    helper.emit('spawn')
    const lock = await acquiring

    const released = lock.release()
    expect(helper.kill).toHaveBeenCalledOnce()
    helper.emit('exit', null, 'SIGTERM')
    await released
    await lock.release()
    expect(helper.kill).toHaveBeenCalledOnce()
    expect(lost).not.toHaveBeenCalled()
  })

  it('reports a missing helper as unsupported', async () => {
    const { helper, acquiring } = await started()
    const missing = Object.assign(new Error('spawn /usr/bin/sleeper ENOENT'), { code: 'ENOENT' })
    helper.emit('error', missing)
    await expect(acquiring).rejects.toMatchObject({
      name: 'PowerInhibitError', code: 'POWER_INHIBIT_UNSUPPORTED', message: '/usr/bin/sleeper is not installed', cause: missing,
    })
  })

  it('rejects with any other start failure', async () => {
    const { helper, acquiring } = await started()
    const denied = Object.assign(new Error('spawn /usr/bin/sleeper EACCES'), { code: 'EACCES' })
    helper.emit('error', denied)
    await expect(acquiring).rejects.toBe(denied)
  })

  it('reports a helper that exits on its own as a lost hold', async () => {
    const { helper, lost, acquiring } = await started()
    helper.emit('spawn')
    const lock = await acquiring

    helper.emit('exit', 1, null)
    expect(lost).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: 'PowerInhibitError', code: 'POWER_INHIBIT_LOST', message: '/usr/bin/sleeper exited (code 1)',
    }))
    await lock.release()
    expect(helper.kill).not.toHaveBeenCalled()
  })

  it('reports a failed kill from release instead of waiting for an exit that never comes', async () => {
    const { helper, acquiring } = await started()
    helper.emit('spawn')
    const lock = await acquiring
    const refused = new Error('kill EPERM')
    helper.kill.mockImplementationOnce(() => {
      helper.emit('error', refused)
      return false
    })

    await expect(lock.release()).rejects.toBe(refused)
  })

  it('starts a real local helper and ends it on release', async () => {
    const lost = vi.fn<(cause: Error) => void>()
    const backend = commandBackend({ name: 'node', locate: async () => process.execPath, args: () => ['-e', 'process.stdin.resume()'] })
    const lock = await backend.acquire('reason', lost)
    await lock.release()
    expect(lost).not.toHaveBeenCalled()
  })

  it('reports a real helper that exits on its own', async () => {
    const lost = Promise.withResolvers<Error>()
    const backend = commandBackend({ name: 'node', locate: async () => process.execPath, args: () => ['-e', 'process.exit(3)'] })
    const lock = await backend.acquire('reason', lost.resolve)
    expect(await lost.promise).toMatchObject({ code: 'POWER_INHIBIT_LOST', message: `${process.execPath} exited (code 3)` })
    await lock.release()
  })

  it('starts a real helper in the root folder, not in the folder dsh runs in', async () => {
    const lost = Promise.withResolvers<Error>()
    const exitByFolder = "process.exit(process.cwd() === require('node:path').parse(process.cwd()).root ? 4 : 5)"
    const backend = commandBackend({ name: 'node', locate: async () => process.execPath, args: () => ['-e', exitByFolder] })
    const lock = await backend.acquire('reason', lost.resolve)
    expect(await lost.promise).toMatchObject({ code: 'POWER_INHIBIT_LOST', message: `${process.execPath} exited (code 4)` })
    await lock.release()
  })

  it('reports a real missing helper as unsupported', async () => {
    const backend = commandBackend({ name: 'missing', locate: async () => '/dsh-power-inhibit-missing-helper', args: () => [] })
    await expect(backend.acquire('reason', vi.fn())).rejects.toMatchObject({ code: 'POWER_INHIBIT_UNSUPPORTED' })
  })
})
