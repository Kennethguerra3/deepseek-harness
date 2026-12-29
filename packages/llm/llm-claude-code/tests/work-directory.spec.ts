/** The CLI's working directory is created on first use, replaced when something deleted it, and removed with its owner. */
import { describe, expect, it } from 'vitest'
import { WorkDirectory } from '../src/work-directory.ts'

/** Directories in memory: `/tmp/work-1`, `/tmp/work-2`, and so on. */
function fakeFiles() {
  const present = new Set<string>()
  const removed: string[] = []
  const gate = { create: Promise.resolve() }
  let created = 0
  const directory = new WorkDirectory({
    create: async () => {
      await gate.create
      const path = `/tmp/work-${++created}`
      present.add(path)
      return path
    },
    exists: path => Promise.resolve(present.has(path)),
    remove: (path) => {
      present.delete(path)
      removed.push(path)
      return Promise.resolve()
    },
  })
  return { directory, present, removed, gate }
}

describe('Claude Code working directory', () => {
  it('creates the directory once for concurrent callers and removes it once on disposal', async () => {
    const { directory, removed } = fakeFiles()
    expect(await Promise.all([directory.path(), directory.path()])).toEqual(['/tmp/work-1', '/tmp/work-1'])
    expect(await directory.path()).toBe('/tmp/work-1')
    await directory.dispose()
    await directory.dispose()
    expect(removed).toEqual(['/tmp/work-1'])
  })

  it('removes nothing when no directory was created', async () => {
    const { directory, removed } = fakeFiles()
    await directory.dispose()
    expect(removed).toEqual([])
  })

  it('creates one replacement for concurrent callers after the directory was deleted', async () => {
    const { directory, present, removed } = fakeFiles()
    present.delete(await directory.path())
    expect(await Promise.all([directory.path(), directory.path()])).toEqual(['/tmp/work-2', '/tmp/work-2'])
    await directory.dispose()
    expect(removed).toEqual(['/tmp/work-2'])
  })

  it('removes a directory still being created when disposal starts and refuses every later call', async () => {
    const { directory, present, removed, gate } = fakeFiles()
    const creation = Promise.withResolvers<undefined>()
    gate.create = creation.promise
    const creating = directory.path()
    await Promise.resolve()
    const disposing = directory.dispose()
    const late = expect(directory.path()).rejects.toMatchObject({ code: 'ABORTED' })
    creation.resolve(undefined)
    expect(await creating).toBe('/tmp/work-1')
    await disposing
    await late
    expect(removed).toEqual(['/tmp/work-1'])
    expect([...present]).toEqual([])
  })

  it('reports a failed creation to its caller and tries again on the next call', async () => {
    const { directory, removed, gate } = fakeFiles()
    const failure = new Error('EACCES')
    gate.create = Promise.reject(failure)
    await expect(directory.path()).rejects.toBe(failure)
    gate.create = Promise.resolve()
    expect(await directory.path()).toBe('/tmp/work-1')
    await directory.dispose()
    expect(removed).toEqual(['/tmp/work-1'])
  })
})
