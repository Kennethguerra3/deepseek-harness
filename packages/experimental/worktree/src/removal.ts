/**
 * Identity validation shared by restoration and removal, and the conservative inspection, including the files Git
 * ignores, before a checkout is removed.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import { WorktreeError } from './error.ts'
import type { RestoreWorktreeRequest } from './types.ts'

/** Runs one Git command in the owner's confinement and reports its complete bounded output. */
export type GitRead = (directory: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>

/**
 * Runs one Git command in the owner's confinement and passes each
 * NUL-terminated stdout field to `onField` without retaining the output;
 * false from `onField` ends the command. Resolves true when `onField` ended it.
 */
export type GitScan = (directory: string, args: string[], onField: (field: string) => boolean) => Promise<boolean>

/** The confined Git runners inspection and removal use. */
export interface GitCommands {
  /** Commands whose output stays small, read whole. */
  readonly read: GitRead
  /** Commands whose output grows with the repository or its worktrees, read as it arrives. */
  readonly scan: GitScan
}

/** Resolved canonical locations of a recorded checkout that validation confirmed. */
export interface CheckoutIdentity {
  readonly root: Awaited<ReturnType<Context['fs']['resolve']>>
  readonly target: Awaited<ReturnType<Context['fs']['resolve']>>
}

/**
 * Confirm that a recorded checkout names a canonical directory inside the
 * configured pool of the source checkout it claims, and that the source is
 * still that repository's top level.
 * @param ctx - execution-world filesystem provider.
 * @param directory - configured relative worktree pool.
 * @param request - saved checkout identity.
 * @param run - bounded Git runner with the owner's policy.
 * @param signal - cancellation of the lookups.
 * @returns the resolved root and target, or null when any identity check fails.
 */
export async function checkoutIdentity(
  ctx: Context, directory: string, request: RestoreWorktreeRequest, run: GitRead, signal: AbortSignal,
): Promise<CheckoutIdentity | null> {
  const { path, repositoryRoot } = request
  const root = await ctx.fs.resolve(repositoryRoot, { signal })
  const pool = await ctx.fs.resolve(directory, { cwd: repositoryRoot, signal })
  const target = await ctx.fs.resolve(path, { cwd: repositoryRoot, signal })
  if (ctx.fs.processPath(root) !== repositoryRoot || ctx.fs.processPath(target) !== path
    || !ctx.fs.contains(root, pool) || !ctx.fs.contains(pool, target) || pool.targetKey === target.targetKey) return null
  const top = await run(repositoryRoot, ['rev-parse', '--show-toplevel'])
  const actualRoot = await ctx.fs.resolve(top.stdout.replace(/\r?\n$/, ''), { cwd: repositoryRoot, signal })
  if (actualRoot.targetKey !== root.targetKey) return null
  return { root, target }
}

/**
 * Find the registration of `target` among the source repository's worktrees.
 * The listing grows with the number of worktrees; it is streamed without an
 * output limit, and its entries are kept in memory while `target` is resolved.
 * @param ctx - execution-world filesystem provider.
 * @param repositoryRoot - a checkout of the repository whose worktrees are listed.
 * @param target - resolved checkout directory.
 * @param scan - streaming Git runner with the owner's policy.
 * @param signal - cancellation of the lookups.
 * @returns the porcelain fields of the matching entry, or undefined when none is registered.
 */
export async function registration(
  ctx: Context, repositoryRoot: string, target: CheckoutIdentity['target'], scan: GitScan, signal: AbortSignal,
): Promise<readonly string[] | undefined> {
  const entries: { path: string; fields: string[] }[] = []
  // Each entry of the -z porcelain listing starts with its worktree line and ends with an empty field.
  let fields: string[] = []
  await scan(repositoryRoot, ['worktree', 'list', '--porcelain', '-z'], (field) => {
    if (field.startsWith('worktree ')) {
      fields = [field]
      entries.push({ path: field.slice('worktree '.length), fields })
    } else if (field.length > 0) fields.push(field)
    return true
  })
  for (const entry of entries) {
    const recorded = await ctx.fs.resolve(entry.path, { cwd: repositoryRoot, signal })
    if (recorded.targetKey === target.targetKey) return entry.fields
  }
  return undefined
}

/**
 * How inspection counts the files Git ignores, which `git worktree remove` deletes with the checkout. Without it,
 * inspection does not list them.
 */
export interface IgnoredFilesCheck {
  /** Streaming runner for the listing; its `WORKTREE_TIMEOUT` stops the listing instead of failing the inspection. */
  readonly scan: GitScan
  /**
   * Directory names that count as regenerable: a directory Git lists whole under one of these names is not counted,
   * while an ignored path inside a tracked directory of that name is.
   */
  readonly regenerableDirectories: readonly string[]
  /** Most listing entries read; one more entry stops the listing. */
  readonly maxPaths: number
}

/** What one inspection and removal did. */
export type RemovalOutcome =
  /** `git worktree remove` removed the checkout. */
  | { readonly kind: 'removed' }
  /** Identity, registration, Git state, a change, or admission kept the checkout. */
  | { readonly kind: 'retained' }
  /**
   * Removal would delete files Git ignores, or their listing stopped first, so the checkout was kept; `sample` holds
   * at most {@link IGNORED_SAMPLE_SIZE} of them, `.env` files first.
   */
  | { readonly kind: 'ignored-files'; readonly sample: readonly string[] }

/** What inspection decided: removal may go on, or the outcome that keeps the checkout. */
export type RemovalInspection = { readonly kind: 'eligible' } | Exclude<RemovalOutcome, { readonly kind: 'removed' }>

/** Most ignored paths an outcome carries, which is what a notice shows. */
export const IGNORED_SAMPLE_SIZE = 3

/** Git's listing of the files it ignores, NUL-terminated and with each wholly ignored directory as one entry. */
const IGNORED_LISTING = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory']

const ELIGIBLE: RemovalInspection = { kind: 'eligible' }
const RETAINED = { kind: 'retained' } as const satisfies RemovalOutcome

/**
 * Inspect the checkout and, when eligible and still admitted after inspection,
 * remove it and its registration with a non-force `git worktree remove`. The
 * branch is never deleted; a rejection can leave a partial directory.
 * @param ctx - execution-world filesystem provider.
 * @param directory - configured relative worktree pool.
 * @param request - saved checkout identity.
 * @param git - Git runners under the policy the caller chose.
 * @param signal - cancellation before or during removal.
 * @param admit - synchronous final admission after inspection; false retains the checkout.
 * @param ignored - how files Git ignores are counted, or null to let removal delete them uncounted.
 * @returns `removed`, or the outcome of the inspection or admission that retained the checkout; Git failures reject.
 */
export async function removeCheckout(
  ctx: Context, directory: string, request: RestoreWorktreeRequest, git: GitCommands, signal: AbortSignal, admit: () => boolean,
  ignored: IgnoredFilesCheck | null,
): Promise<RemovalOutcome> {
  const inspection = await inspectRemoval(ctx, directory, request, git, signal, ignored)
  if (inspection.kind !== 'eligible') return inspection
  signal.throwIfAborted()
  if (!admit()) return RETAINED
  await git.read(request.repositoryRoot, ['worktree', 'remove', '--', request.path])
  return { kind: 'removed' }
}

/**
 * Verify checkout identity and that `git status` reports no tracked changes or
 * untracked files; its output is read only up to the first entry. Edits to
 * skip-worktree or assume-unchanged files are not counted, as `git status` hides
 * them; `git worktree remove` discards them. A checkout whose administrative
 * directory holds submodule repositories is ineligible, as Git refuses to
 * remove it; a committed embedded repository is not inspected, so Git's refusal
 * of that removal rejects. With `ignored`, the files Git ignores are listed last,
 * as {@link ignoredFiles} describes, and any it counts keep the checkout.
 * @param ctx - execution-world filesystem provider.
 * @param directory - configured relative worktree pool.
 * @param request - saved checkout identity.
 * @param git - Git runners under the policy the caller chose.
 * @param signal - cancellation of inspection.
 * @param ignored - how files Git ignores are counted, or null to leave them uncounted.
 * @returns `eligible`, or the outcome that keeps the checkout; inspection failures reject.
 */
export async function inspectRemoval(
  ctx: Context, directory: string, request: RestoreWorktreeRequest, git: GitCommands, signal: AbortSignal,
  ignored: IgnoredFilesCheck | null,
): Promise<RemovalInspection> {
  const { path, branch } = request
  const identity = await checkoutIdentity(ctx, directory, request, git.read, signal)
  if (identity === null) return RETAINED
  if ((await ctx.fs.lstat(path, undefined, signal))?.type !== 'directory') return RETAINED
  const fields = await registration(ctx, request.repositoryRoot, identity.target, git.scan, signal)
  // The primary registration is excluded even when the configured pool contains it.
  if (fields === undefined || !fields.includes(`branch refs/heads/${branch}`)
    || fields.some(field => field === 'detached' || field.startsWith('locked') || field.startsWith('prunable'))) return RETAINED
  const head = await git.read(path, ['symbolic-ref', 'HEAD'])
  if (head.stdout.trim() !== `refs/heads/${branch}`) return RETAINED
  const changed = await git.scan(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'], () => false)
  if (changed) return RETAINED
  // Git refuses removal whenever this directory exists, populated or not.
  const modules = await git.read(path, ['rev-parse', '--git-path', 'modules'])
  if (await ctx.fs.lstat(modules.stdout.replace(/\r?\n$/, ''), { cwd: path }, signal) !== undefined) return RETAINED
  if (ignored === null) return ELIGIBLE
  const sample = await ignoredFiles(path, ignored)
  return sample === null ? ELIGIBLE : { kind: 'ignored-files', sample }
}

/**
 * List the files Git ignores in a checkout with `git ls-files --others --ignored --exclude-standard --directory`, so a
 * wholly ignored directory is one entry that Git does not descend into and nothing below it is listed apart from it.
 * Such a directory entry is not counted when its own name is regenerable; every other entry is, including any path
 * inside a tracked directory of a regenerable name, and a `.env` entry always is. The listing stops at the entry after
 * `maxPaths` and on its `WORKTREE_TIMEOUT`.
 * @param path - checkout directory.
 * @param check - runner, regenerable directory names, and entry limit.
 * @returns null when the complete listing counted no file; otherwise at most {@link IGNORED_SAMPLE_SIZE} counted
 *   paths, `.env` files first and each group in listing order, which is empty when the listing stopped before one.
 * @throws the runner's failures other than its timeout, including caller cancellation.
 */
async function ignoredFiles(path: string, check: IgnoredFilesCheck): Promise<readonly string[] | null> {
  const regenerable = new Set(check.regenerableDirectories)
  // The first counted entry always enters its empty group, so empty groups mean nothing was counted.
  const environment: string[] = []
  const other: string[] = []
  let entries = 0
  let stopped: boolean
  try {
    stopped = await check.scan(path, IGNORED_LISTING, (entry) => {
      if (entries === check.maxPaths) return false
      entries += 1
      const environmentFile = isEnvironmentFile(entry)
      if (!environmentFile && regenerableDirectory(entry, regenerable)) return true
      const group = environmentFile ? environment : other
      if (group.length < IGNORED_SAMPLE_SIZE) group.push(entry)
      return true
    })
  } catch (error) {
    if (!(error instanceof WorktreeError && error.code === 'WORKTREE_TIMEOUT')) throw error
    stopped = true
  }
  const sample = [...environment, ...other].slice(0, IGNORED_SAMPLE_SIZE)
  return sample.length === 0 && !stopped ? null : sample
}

/** Whether the entry is a directory Git lists whole, which ends with `/`, under a regenerable name of its own. */
function regenerableDirectory(entry: string, regenerable: ReadonlySet<string>): boolean {
  return entry.endsWith('/') && regenerable.has(lastName(entry))
}

/** Whether the entry's last name starts with `.env`, as `.env` and `.env.local` do. */
function isEnvironmentFile(entry: string): boolean {
  return lastName(entry).startsWith('.env')
}

/** The last name of the entry's path, without the trailing `/` of a directory entry. */
function lastName(entry: string): string {
  const path = entry.replace(/\/$/, '')
  return path.slice(path.lastIndexOf('/') + 1)
}
