/**
 * The directory Claude Code runs in. It is created empty and owned by this plugin, so a relative path that a
 * prompt mentions names no file, and the CLI's own read permission covers nothing a user stored.
 */
import { LlmError } from '@deepseek-ai/dsh-llm'

/** File operations of the working directory; tests substitute them. */
export interface WorkDirectoryFiles {
  /** Create a new empty directory and return its path. */
  create(): Promise<string>
  /** Whether the path still names a directory. */
  exists(path: string): Promise<boolean>
  /** Remove a directory and everything in it. */
  remove(path: string): Promise<void>
}

/**
 * A directory created on first use, replaced when something else deleted it, and removed with its owner. Calls run
 * one at a time, so concurrent callers share one directory and a disposal sees every directory a call created.
 */
export class WorkDirectory {
  private current: string | undefined
  private disposed = false
  private last: Promise<void> = Promise.resolve()

  /** @param files - file operations of the directory. */
  constructor(private readonly files: WorkDirectoryFiles) {}

  /** Run `step` after every earlier step has settled. */
  private inTurn<T>(step: () => Promise<T>): Promise<T> {
    const turn = this.last.then(step)
    // The caller of a failed step receives its failure; the next step only waits for it to settle.
    this.last = turn.then(() => {}, () => {})
    return turn
  }

  /**
   * The directory, created by the first caller and created again when a temporary-file cleaner deleted it.
   * @returns its absolute path; the directory existed when this call checked it.
   * @throws {LlmError} `ABORTED` once disposal started; otherwise what `create` or `exists` rejected with, and the
   *   next call tries again.
   */
  path(): Promise<string> {
    return this.inTurn(async () => {
      if (this.disposed) throw new LlmError('The Claude Code route was closed', 'ABORTED')
      if (this.current === undefined || !await this.files.exists(this.current)) this.current = await this.files.create()
      return this.current
    })
  }

  /**
   * Refuse later calls and remove the directory, if one was created.
   * @returns after every earlier call settled and the removal finished.
   */
  dispose(): Promise<void> {
    this.disposed = true
    return this.inTurn(async () => {
      const path = this.current
      this.current = undefined
      if (path !== undefined) await this.files.remove(path)
    })
  }
}
