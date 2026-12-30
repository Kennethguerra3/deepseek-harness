import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const PRODUCTION_PROFILE_PROCESS_TIMEOUT_MS = 60_000
const PRODUCTION_PROFILE_TEST_TIMEOUT_MS = PRODUCTION_PROFILE_PROCESS_TIMEOUT_MS + 15_000

const fixtureDir = fileURLToPath(new URL('./fixtures/loader/', import.meta.url))
const driver = join(fixtureDir, 'driver.ts')
const configPath = join(fixtureDir, 'agent-cli.patch.yml')
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

describe('agent CLI model routes public Loader composition', () => {
  it('registers the shipped rows that are turned on, with the services they need, and starts no CLI', async () => {
    const { stdout, stderr } = await runLoaderSmoke({
      label: 'llm-agent-cli Loader composition',
      tempDirPrefix: 'dsh-llm-agent-cli-loader-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      binArgs: [configPath],
      tsconfigPath: repoTsconfig,
      processTimeoutMs: PRODUCTION_PROFILE_PROCESS_TIMEOUT_MS,
      env: {
        // Loading the optional package and listing its models must not look up or start any CLI.
        PATH: '',
      },
    })

    expect(stderr).toBe('')
    expect(JSON.parse(stdout)).toEqual({
      // OpenCode keeps the shipped default, which is off.
      routes: [
        { id: 'copilot-cli', name: 'GitHub Copilot (subscription)' },
        { id: 'grok-cli', name: 'Grok (subscription)' },
        { id: 'droid-cli', name: 'Factory Droid (subscription)' },
      ],
      droidModels: ['default'],
    })
  }, PRODUCTION_PROFILE_TEST_TIMEOUT_MS)
})
