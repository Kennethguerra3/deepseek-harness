import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { WorktreeError } from '../src/error.ts'
import { inspectRemoval, removeCheckout } from '../src/removal.ts'
import type { GitCommands, GitRead, GitScan, IgnoredFilesCheck, RemovalOutcome } from '../src/removal.ts'
import type { RestoreWorktreeRequest } from '../src/types.ts'
import { git, harness, repository, testAgent } from './harness.ts'

/** A Git runner over the fixture's unconfined git, as the service's danger-full-access runner behaves. */
const run: GitRead = async (directory, args) => ({ stdout: await git(directory, ...args), exitCode: 0 })

/** Pass each NUL-terminated field of `text` to `onField` as the streaming runner does; true when it stopped early. */
function scanText(text: string, onField: (field: string) => boolean): boolean {
  return !text.split('\0').slice(0, -1).every(field => onField(field))
}

/** A streaming runner over the same git; it reads the output whole, then passes its fields in order. */
const scan: GitScan = async (directory, args, onField) => scanText(await git(directory, ...args), onField)

const commands: GitCommands = { read: run, scan }

/** The ignored-file check archive cleanup runs under the default `retain` policy, with a short regenerable list. */
const counted: IgnoredFilesCheck = { scan, regenerableDirectories: ['node_modules', 'dist', 'build', 'target'], maxPaths: 5_000 }

const RETAINED: RemovalOutcome = { kind: 'retained' }
const REMOVED: RemovalOutcome = { kind: 'removed' }

/** The inspection-and-removal step archive cleanup runs, with the pool the harness configures. */
function remove(
  ctx: Context, _agent: Agent, request: RestoreWorktreeRequest, admit: () => boolean = () => true,
  ignored: IgnoredFilesCheck | null = counted,
): Promise<RemovalOutcome> {
  return removeCheckout(ctx, '.agents/worktrees', request, commands, new AbortController().signal, admit, ignored)
}

/** Ignore `patterns` in the fixture's checkouts through the repository's excludes file. */
async function exclude(worktree: RestoreWorktreeRequest, ...patterns: string[]): Promise<void> {
  await git(worktree.path, 'config', 'core.excludesFile', join(worktree.repositoryRoot, 'exclude'))
  await writeFile(join(worktree.repositoryRoot, 'exclude'), patterns.map(pattern => `${pattern}\n`).join(''))
}

/** Write each file below `root`, creating its directories. */
async function files(root: string, ...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), 'fixture')
  }
}

/**
 * Commit a file at each path of the checkout. A directory that holds a tracked file is listed entry by entry; one
 * whose untracked contents Git all ignores is listed as one entry.
 */
async function tracked(worktree: RestoreWorktreeRequest, ...paths: string[]): Promise<void> {
  await files(worktree.path, ...paths)
  await git(worktree.path, 'add', ...paths)
  await git(worktree.path, 'commit', '-m', 'tracked directories')
}

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

async function fixture() {
  const root = await repository()
  disposers.push(() => rm(root, { recursive: true, force: true }))
  const ctx = await harness(root)
  disposers.push(() => ctx.fiber.dispose())
  const agent = await testAgent(ctx, root)
  const worktree = await ctx.worktrees.create(agent, { name: 'archive-me' })
  return { ctx, agent, worktree, root }
}

describe('safe worktree removal', () => {
  // Creation, a commit, two inspections that each end with the ignored-file `git ls-files` listing, removal, and
  // restoration run real Git; that took 13 s alone and 15 s beside this file's other cases on a loaded Windows host,
  // so the budget matches the 60 s that shared-host lanes give through DSH_COVERAGE_TEST_TIMEOUT_MS.
  it('removes a clean checkout, preserves local commits and restores the retained branch', { timeout: 60_000 }, async () => {
    const { ctx, agent, worktree, root } = await fixture()
    await writeFile(join(worktree.path, 'local.txt'), 'not pushed\n')
    await git(worktree.path, 'add', 'local.txt')
    await git(worktree.path, 'commit', '-m', 'local commit')
    const head = await git(worktree.path, 'rev-parse', 'HEAD')
    expect(await remove(ctx, agent, worktree, () => false)).toEqual(RETAINED)
    await access(worktree.path)
    expect(await remove(ctx, agent, worktree)).toEqual(REMOVED)
    await expect(access(worktree.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await git(root, 'rev-parse', worktree.branch)).toBe(head)
    expect(await git(root, 'worktree', 'list', '--porcelain')).not.toContain(worktree.path)
    expect(await ctx.worktrees.restore(agent, worktree)).toEqual({ path: worktree.path, branchRecreated: false })
    expect(await git(worktree.path, 'rev-parse', 'HEAD')).toBe(head)
  })

  it.each(['modified', 'staged', 'untracked'] as const)(
    'retains %s files', async (kind) => {
      const { ctx, agent, worktree } = await fixture()
      if (kind === 'untracked') await writeFile(join(worktree.path, 'new.txt'), 'keep')
      else {
        await writeFile(join(worktree.path, 'tracked.txt'), 'keep\n')
        if (kind === 'staged') await git(worktree.path, 'add', 'tracked.txt')
      }
      expect(await remove(ctx, agent, worktree)).toEqual(RETAINED)
      await access(worktree.path)
    },
  )

  it.each(['assume-unchanged', 'skip-worktree'] as const)(
    'removes a checkout whose only edits are to %s files, which git status hides', async (flag) => {
      const { ctx, agent, worktree } = await fixture()
      await writeFile(join(worktree.path, 'tracked.txt'), 'hidden edit\n')
      await git(worktree.path, 'update-index', `--${flag}`, 'tracked.txt')
      expect(await git(worktree.path, 'status', '--porcelain')).toBe('')
      expect(await remove(ctx, agent, worktree)).toEqual(REMOVED)
      await expect(access(worktree.path)).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )

  it('retains a checkout holding a submodule repository, which Git refuses to remove', async () => {
    const { ctx, agent, worktree, root } = await fixture()
    const source = await repository()
    disposers.push(() => rm(source, { recursive: true, force: true }))
    await git(worktree.path, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'nested')
    await git(worktree.path, 'commit', '-m', 'submodule')
    expect(await git(worktree.path, 'status', '--porcelain')).toBe('')
    expect(await remove(ctx, agent, worktree)).toEqual(RETAINED)
    await access(join(worktree.path, 'nested', 'tracked.txt'))
    await expect(git(root, 'worktree', 'remove', worktree.path)).rejects.toThrow('working trees containing submodules cannot be moved or removed')
  })

  it('removes a checkout whose submodule was never initialized there, as Git does', async () => {
    const root = await repository()
    disposers.push(() => rm(root, { recursive: true, force: true }))
    const source = await repository()
    disposers.push(() => rm(source, { recursive: true, force: true }))
    await git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'nested')
    await git(root, 'commit', '-m', 'submodule')
    const ctx = await harness(root)
    disposers.push(() => ctx.fiber.dispose())
    const agent = await testAgent(ctx, root)
    const worktree = await ctx.worktrees.create(agent, { name: 'archive-me' })
    expect(await git(worktree.path, 'ls-files', '--stage', 'nested')).toMatch(/^160000 /)
    expect(await remove(ctx, agent, worktree)).toEqual(REMOVED)
    await expect(access(worktree.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('leaves a committed embedded repository to Git, which refuses the removal', async () => {
    const { ctx, agent, worktree } = await fixture()
    const source = await repository()
    disposers.push(() => rm(source, { recursive: true, force: true }))
    await git(worktree.path, 'clone', source, 'nested')
    await git(worktree.path, 'add', '-A')
    await git(worktree.path, 'commit', '-m', 'embedded repository')
    expect(await git(worktree.path, 'status', '--porcelain')).toBe('')
    await expect(remove(ctx, agent, worktree)).rejects.toThrow('working trees containing submodules cannot be moved or removed')
    await access(join(worktree.path, 'nested', 'tracked.txt'))
  })

  it('removes a checkout with ignored files when no check counts them, as Git does without force', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, '.env', 'node_modules/')
    await files(worktree.path, '.env', 'node_modules/dep/index.js')
    expect(await remove(ctx, agent, worktree, undefined, null)).toEqual(REMOVED)
    await expect(access(worktree.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await git(worktree.repositoryRoot, 'rev-parse', worktree.branch)).toBe(worktree.baseCommit)
  })

  it('retains a checkout whose removal would delete ignored files, sampling .env files first', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, '.env*', '*.log', 'config.json', 'secrets/', 'node_modules/')
    await tracked(worktree, 'sub/tracked.txt')
    await files(worktree.path, 'z.log', 'config.json', 'secrets/key.pem', 'sub/.env.production', '.env', 'node_modules/dep/index.js')
    expect(await remove(ctx, agent, worktree)).toEqual({ kind: 'ignored-files', sample: ['.env', 'sub/.env.production', 'config.json'] })
    await access(join(worktree.path, '.env'))
  })

  it('samples at most three ignored files', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, '.env*', '*.log')
    await tracked(worktree, 'deep/tracked.txt')
    await files(worktree.path, 'a.log', '.env', '.env.local', '.env.test', 'deep/.env.production')
    expect(await remove(ctx, agent, worktree)).toEqual({ kind: 'ignored-files', sample: ['.env', '.env.local', '.env.test'] })
    await files(worktree.path, 'b.log', 'c.log', 'd.log')
    await rm(join(worktree.path, '.env.local'))
    await rm(join(worktree.path, '.env.test'))
    await rm(join(worktree.path, 'deep', '.env.production'))
    expect(await remove(ctx, agent, worktree)).toEqual({ kind: 'ignored-files', sample: ['.env', 'a.log', 'b.log'] })
  })

  it('removes a checkout whose ignored files all lie in regenerable directories that Git lists whole', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, 'node_modules/', 'dist/', 'target/', '*.js')
    await tracked(worktree, 'packages/a/package.json')
    await files(worktree.path, 'node_modules/dep/.env', 'packages/a/dist/index.js', 'target/debug/app', 'packages/a/node_modules/x/y.txt')
    expect(await remove(ctx, agent, worktree)).toEqual(REMOVED)
    await expect(access(worktree.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('counts ignored files inside a tracked directory of a regenerable name, a .env file first, but not one listed whole', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, '.env', '*.bin', 'node_modules/')
    await tracked(worktree, 'build/README.md', 'target/README.md')
    await files(worktree.path, 'build/.env', 'target/app.bin', 'build/node_modules/dep/index.js')
    expect(await remove(ctx, agent, worktree)).toEqual({ kind: 'ignored-files', sample: ['build/.env', 'target/app.bin'] })
    await access(join(worktree.path, 'build', '.env'))
  })

  it('counts an untracked directory whose contents Git all ignores as one entry, even when it holds only regenerable ones', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, 'node_modules/')
    await files(worktree.path, 'scratch/node_modules/dep/index.js')
    expect(await remove(ctx, agent, worktree)).toEqual({ kind: 'ignored-files', sample: ['scratch/'] })
  })

  it('counts an ignored file whose own name, not a directory of its path, matches a regenerable directory', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, 'dist')
    await files(worktree.path, 'dist')
    expect(await remove(ctx, agent, worktree)).toEqual({ kind: 'ignored-files', sample: ['dist'] })
  })

  it('removes a checkout whose ignored listing holds exactly maxPaths regenerable entries, and keeps one that holds more', async () => {
    const { ctx, agent, worktree } = await fixture()
    await exclude(worktree, 'node_modules/', 'dist/')
    await files(worktree.path, 'node_modules/dep/index.js', 'dist/index.js')
    const limited = (maxPaths: number): IgnoredFilesCheck => ({ ...counted, maxPaths })
    expect(await inspectRemoval(ctx, '.agents/worktrees', worktree, commands, new AbortController().signal, limited(2)))
      .toEqual({ kind: 'eligible' })
    // A listing cut short could still hold a file the remaining entries name, so the sample stays empty and the checkout stays.
    expect(await remove(ctx, agent, worktree, undefined, limited(1))).toEqual({ kind: 'ignored-files', sample: [] })
    await access(worktree.path)
  })

  it('passes each NUL-terminated entry whole, so a path with a line break or quote is one entry', async () => {
    const { ctx, agent, worktree } = await fixture()
    const listed = vi.fn<GitScan>(async (directory, args, onField) => args[0] === 'ls-files'
      ? scanText('node_modules/\0line\nbreak "quoted".env\0', onField)
      : await scan(directory, args, onField))
    expect(await remove(ctx, agent, worktree, undefined, { ...counted, scan: listed }))
      .toEqual({ kind: 'ignored-files', sample: ['line\nbreak "quoted".env'] })
    expect(listed).toHaveBeenCalledWith(worktree.path, expect.arrayContaining(['ls-files', '-z', '--ignored', '--directory']), expect.any(Function))
  })

  it('keeps a checkout whose ignored listing times out, and rejects any other listing failure', async () => {
    const { ctx, agent, worktree } = await fixture()
    const failing = (code: 'WORKTREE_TIMEOUT' | 'WORKTREE_COMMAND_FAILED'): GitScan => async () => {
      throw new WorktreeError('listing failed', code)
    }
    expect(await remove(ctx, agent, worktree, undefined, { ...counted, scan: failing('WORKTREE_TIMEOUT') }))
      .toEqual({ kind: 'ignored-files', sample: [] })
    await expect(remove(ctx, agent, worktree, undefined, { ...counted, scan: failing('WORKTREE_COMMAND_FAILED') }))
      .rejects.toMatchObject({ code: 'WORKTREE_COMMAND_FAILED' })
    await access(worktree.path)
  })

  it.each(['locked', 'detached', 'branch-mismatch', 'outside-pool', 'missing', 'nested-repository'] as const)(
    'retains a %s checkout', async (kind) => {
      const { ctx, agent, worktree, root } = await fixture()
      let request = worktree
      if (kind === 'locked') await git(root, 'worktree', 'lock', worktree.path)
      if (kind === 'detached') await git(worktree.path, 'checkout', '--detach')
      if (kind === 'branch-mismatch') await git(worktree.path, 'checkout', '-b', 'other-branch')
      if (kind === 'outside-pool') request = { ...worktree, path: root }
      if (kind === 'missing') await git(root, 'worktree', 'remove', worktree.path)
      if (kind === 'nested-repository') {
        const nested = join(worktree.path, 'nested')
        await mkdir(nested)
        await git(nested, 'init')
      }
      expect(await remove(ctx, agent, request)).toEqual(RETAINED)
      expect(await git(root, 'rev-parse', worktree.branch)).toBe(worktree.baseCommit)
    },
  )

  it.each(['repository identity', 'registration', 'checked-out branch'] as const)(
    'retains a checkout when the %s changes during inspection', async (changed) => {
      const { ctx, worktree, root } = await fixture()
      const read = vi.fn(async (directory: string, args: string[]) => {
        if (changed === 'repository identity' && args[0] === 'rev-parse') return { stdout: worktree.path, exitCode: 0 }
        if (changed === 'checked-out branch' && args[0] === 'symbolic-ref') return { stdout: 'refs/heads/other', exitCode: 0 }
        return { stdout: await git(directory, ...args), exitCode: 0 }
      })
      const listed: GitScan = async (directory, args, onField) => changed === 'registration' && args[0] === 'worktree'
        ? scanText(`worktree ${root}\0branch refs/heads/main\0\0`, onField)
        : await scan(directory, args, onField)
      expect(await inspectRemoval(ctx, '.agents/worktrees', worktree, { read, scan: listed }, new AbortController().signal, counted))
        .toEqual(RETAINED)
      await access(worktree.path)
    },
  )


  it('restores over the identity checks removal shares, rejecting a target outside the pool', async () => {
    const { ctx, agent, worktree, root } = await fixture()
    await git(root, 'worktree', 'remove', worktree.path)
    await expect(ctx.worktrees.restore(agent, { ...worktree, path: join(root, 'outside-pool') })).rejects.toThrow('canonical directory inside the configured pool')
    expect(await ctx.worktrees.restore(agent, worktree)).toEqual({ path: worktree.path, branchRecreated: false })
  })

})
