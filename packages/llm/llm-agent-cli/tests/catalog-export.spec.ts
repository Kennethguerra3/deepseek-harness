import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ACP_AGENTS } from '@deepseek-ai/dsh-subagent-acp-agents/catalog'

/**
 * The read-only profile of Grok Build is a file at the root of the catalog's package, which the catalog finds from its
 * own module's location. The route loads the catalog through the `./catalog` export, so the built module that the
 * export names must sit where the source's relative path still reaches the profile, and the profile must ship with the
 * package. The desktop app keeps that same root file outside its archive.
 */

interface Manifest {
  readonly exports: Readonly<Record<string, { readonly default: string }>>
  readonly files: readonly string[]
}

const manifestPath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-subagent-acp-agents/package.json')
const root = dirname(manifestPath)
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest
const profile = join(root, 'grok-read-only.md')

/** The profile that a Grok Build run is started with. */
function launchedProfile(): string | undefined {
  const flag = '--agent-profile='
  return ACP_AGENTS.grok.launch(undefined).args.find(arg => arg.startsWith(flag))?.slice(flag.length)
}

describe('the Grok Build profile behind the catalog export', () => {
  it('is the file at the package root', () => {
    expect(launchedProfile()).toBe(profile)
    expect(existsSync(profile)).toBe(true)
  })

  it('is reached from the built module that the export names, which ships with the profile', () => {
    const fromSource = relative(join(root, 'src'), profile)
    const built = resolve(root, manifest.exports['./catalog']!.default)
    expect(resolve(dirname(built), fromSource)).toBe(profile)
    expect(manifest.files).toContain('grok-read-only.md')
    expect(manifest.files).toContain(relative(root, built).replaceAll('\\', '/'))
  })
})
