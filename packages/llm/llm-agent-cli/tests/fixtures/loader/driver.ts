#!/usr/bin/env node
/** Inspect the shipped model route rows without starting any agent CLI. */

import { fileURLToPath } from 'node:url'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-llm'
import { bootProductionProfile } from '../../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) {
  throw new Error('llm-agent-cli Loader composition driver requires a config path')
}

const ctx = await bootProductionProfile({
  binName: 'llm-agent-cli-loader-composition',
  profile: 'headless',
  overlayPaths: [
    fileURLToPath(new URL('../../../cordis.patch.yml', import.meta.url)),
    resolveConfigPath(configPath, undefined),
  ],
})

try {
  const routes = ctx.llm.listProviders().filter(provider => provider.id.endsWith('-cli'))
  process.stdout.write(`${JSON.stringify({
    routes,
    droidModels: (await ctx.llm.listModels('droid-cli')).map(model => model.id),
  })}\n`)
} finally {
  await ctx.fiber.dispose()
}
