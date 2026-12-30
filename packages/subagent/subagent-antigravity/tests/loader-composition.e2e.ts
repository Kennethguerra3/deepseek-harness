import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const PRODUCTION_PROFILE_PROCESS_TIMEOUT_MS = 60_000
const PRODUCTION_PROFILE_TEST_TIMEOUT_MS = PRODUCTION_PROFILE_PROCESS_TIMEOUT_MS + 15_000

const fixtureDir = fileURLToPath(new URL(
  './fixtures/loader/',
  import.meta.url,
))
const driver = join(fixtureDir, 'driver.ts')
const configPath = join(fixtureDir, 'antigravity.patch.yml')
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

describe('Antigravity provider public Loader composition', () => {
  it('loads the configured default, a named instance, their tools, and job controls without starting the CLI', async () => {
    const { stdout, stderr } = await runLoaderSmoke({
      label: 'subagent-antigravity Loader composition',
      tempDirPrefix: 'dsh-subagent-antigravity-loader-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      binArgs: [configPath],
      tsconfigPath: repoTsconfig,
      processTimeoutMs: PRODUCTION_PROFILE_PROCESS_TIMEOUT_MS,
      env: {
        // Loading the optional package must not probe or start the Antigravity CLI.
        PATH: '',
      },
    })

    expect(stderr).toBe('')
    expect(JSON.parse(stdout)).toEqual({
      providers: ['antigravity', 'antigravity-edits'],
      providerDetails: [
        {
          name: 'antigravity',
          capabilities: {
            agentOptions: false,
            agentPreset: false,
            depthLimit: false,
          },
          inheritsParentContext: false,
        },
        {
          name: 'antigravity-edits',
          capabilities: {
            agentOptions: false,
            agentPreset: false,
            depthLimit: false,
          },
          inheritsParentContext: false,
        },
      ],
      tools: [
        {
          name: 'subagent_antigravity',
          parameterNames: ['description', 'name', 'prompt'],
          required: ['description', 'prompt'],
        },
        {
          name: 'subagent_antigravity_edits',
          parameterNames: ['description', 'name', 'prompt'],
          required: ['description', 'prompt'],
        },
      ],
      jobTools: ['job_kill', 'job_list', 'job_output'],
      starts: 0,
    })
  }, PRODUCTION_PROFILE_TEST_TIMEOUT_MS)
})
