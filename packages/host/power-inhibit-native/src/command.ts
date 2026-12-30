/** Sleep hold held by a helper process that dsh starts on the local computer and ends on release. @module */

import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { posix } from 'node:path'
import { PowerInhibitError, type PowerInhibitBackend, type PowerInhibitLock } from '@deepseek-ai/dsh-power-inhibit'

/** Helper command that holds the computer awake for as long as it runs. */
export interface InhibitCommand {
  /** Backend name used in logs. */
  readonly name: string
  /**
   * Find the helper's executable. A bare name is never started: `spawn` would search dsh's `PATH`, whose empty or
   * relative entries search the folder dsh runs in, which can be an untrusted workspace.
   * @returns the absolute path, or undefined when the helper is not installed.
   */
  locate(): Promise<string | undefined>
  /**
   * Arguments of one hold.
   * @param reason - text the operating system may show for the hold.
   * @returns the argument list.
   */
  args(reason: string): string[]
}

/**
 * Whether a file is an executable dsh may start.
 * @param file - absolute path of the candidate.
 * @returns whether the path is a regular file with execute permission.
 */
export type ExecutableCheck = (file: string) => Promise<boolean>

/** The macOS helper, at its fixed system location. */
const CAFFEINATE_PATH = '/usr/bin/caffeinate'

/** The part of a started helper process the backend uses; a Node `ChildProcess` satisfies it. */
export interface InhibitorProcess {
  kill(): boolean
  once(event: 'spawn', listener: () => void): this
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): this
}

/** Start a helper process. */
export type SpawnInhibitor = (command: string, args: string[]) => InhibitorProcess

/**
 * Check a candidate on the local file system.
 * @param file - absolute path of the candidate.
 * @returns whether the path is a regular file with execute permission.
 * @throws the file system error when the path cannot be read, such as when it is missing.
 */
export async function isExecutableFile(file: string): Promise<boolean> {
  if (!(await stat(file)).isFile()) return false
  await access(file, constants.X_OK)
  return true
}

/**
 * Look a helper up in the absolute folders of a POSIX `PATH`, skipping empty and relative entries.
 * @param name - bare executable name.
 * @param path - the `PATH` value, if any.
 * @param isExecutable - candidate check.
 * @returns the absolute path of the first match, or undefined.
 */
async function findOnAbsolutePath(name: string, path: string | undefined, isExecutable: ExecutableCheck): Promise<string | undefined> {
  for (const folder of (path ?? '').split(posix.delimiter).filter(entry => posix.isAbsolute(entry))) {
    const candidate = posix.join(folder, name)
    let executable = false
    try {
      executable = await isExecutable(candidate)
    } catch (_unusableCandidate) {
      // A missing or unreadable candidate leaves the next folder to try.
    }
    if (executable) return candidate
  }
  return undefined
}

/**
 * `caffeinate -i -s -w <pid>`: prevents idle sleep, and system sleep on AC power, until dsh exits.
 * @param pid - dsh process id, so the helper ends with dsh even when dsh cannot release it.
 * @returns the macOS helper command, started from `/usr/bin`.
 */
export function caffeinateCommand(pid: number): InhibitCommand {
  return { name: 'caffeinate', locate: () => Promise.resolve(CAFFEINATE_PATH), args: () => ['-i', '-s', '-w', String(pid)] }
}

/**
 * `systemd-inhibit --what=sleep --mode=block cat`: a logind sleep block held while `cat` waits on a pipe from dsh,
 * so the helper ends with dsh because the pipe closes.
 * @param env - dsh's environment; its `PATH` is read on each hold.
 * @param isExecutable - candidate check; tests replace it.
 * @returns the Linux helper command, found only in the absolute folders of `PATH`.
 */
export function systemdInhibitCommand(env: Readonly<NodeJS.ProcessEnv>, isExecutable: ExecutableCheck = isExecutableFile): InhibitCommand {
  return {
    name: 'systemd-inhibit',
    locate: () => findOnAbsolutePath('systemd-inhibit', env.PATH, isExecutable),
    args: reason => ['--what=sleep', '--who=dsh', `--why=${reason}`, '--mode=block', 'cat'],
  }
}

/**
 * Start a helper on this computer with a stdin pipe it can wait on. A local process, not `ctx.subprocess`: that
 * service may run commands on another machine, whose sleep is not the one to prevent. The helper runs in the root
 * folder, not in the folder dsh runs in, which can be an untrusted workspace.
 * @param command - absolute path of the executable.
 * @param args - helper arguments.
 * @returns the started process.
 */
export function spawnLocalInhibitor(command: string, args: string[]): InhibitorProcess {
  return spawn(command, args, { cwd: '/', stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
}

/**
 * Hold the computer awake with one helper process per hold.
 * @param command - helper command.
 * @param start - process starter; tests replace it.
 * @returns backend whose hold ends when the helper is ended or exits on its own, and that reports a helper it cannot
 *   find as unsupported.
 */
export function commandBackend(command: InhibitCommand, start: SpawnInhibitor = spawnLocalInhibitor): PowerInhibitBackend {
  return {
    name: command.name,
    async acquire(reason, onLost) {
      const executable = await command.locate()
      if (executable === undefined) {
        throw new PowerInhibitError(`${command.name} is not installed`, 'POWER_INHIBIT_UNSUPPORTED')
      }
      return startHelper(executable, command.args(reason), start, onLost)
    },
  }
}

/**
 * Start one helper and hold while it runs.
 * @param executable - absolute path of the helper.
 * @param args - helper arguments.
 * @param start - process starter.
 * @param onLost - called once when the helper exits before release.
 * @returns the hold, once the helper started.
 */
function startHelper(
  executable: string, args: string[], start: SpawnInhibitor, onLost: (cause: Error) => void,
): Promise<PowerInhibitLock> {
  return new Promise<PowerInhibitLock>((resolve, reject) => {
    const child = start(executable, args)
    // Settles when the helper exits, or when ending it failed and it may still run.
    const settled = Promise.withResolvers<undefined>()
    let killError: Error | undefined
    let phase: 'starting' | 'held' | 'releasing' | 'ended' = 'starting'
    const lock: PowerInhibitLock = {
      async release() {
        if (phase === 'held') {
          phase = 'releasing'
          child.kill()
        }
        await settled.promise
        if (killError !== undefined) throw killError
      },
    }
    child.on('error', (error) => {
      // After a successful start, Node reports only a failed kill here.
      if (phase !== 'starting') {
        killError = error
        settled.resolve(undefined)
        return
      }
      phase = 'ended'
      reject(error.code === 'ENOENT'
        ? new PowerInhibitError(`${executable} is not installed`, 'POWER_INHIBIT_UNSUPPORTED', { cause: error })
        : error)
    })
    child.once('spawn', () => {
      phase = 'held'
      resolve(lock)
    })
    child.once('exit', (code, signal) => {
      const lost = phase === 'held'
      phase = 'ended'
      settled.resolve(undefined)
      if (lost) {
        onLost(new PowerInhibitError(`${executable} exited (${signal ?? `code ${code}`})`, 'POWER_INHIBIT_LOST'))
      }
    })
  })
}
