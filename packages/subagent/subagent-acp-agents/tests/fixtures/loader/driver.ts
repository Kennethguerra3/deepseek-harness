#!/usr/bin/env node
/** Inspect the shipped ACP agent rows without invoking any product. */

import { fileURLToPath } from 'node:url'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-tools'
import { bootProductionProfile } from '../../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) {
  throw new Error('subagent-acp-agents Loader composition driver requires a config path')
}

let starts = 0
const ctx = await bootProductionProfile({
  binName: 'subagent-acp-agents-loader-composition',
  profile: 'headless',
  overlayPaths: [
    fileURLToPath(new URL('../../../cordis.patch.yml', import.meta.url)),
    resolveConfigPath(configPath, undefined),
  ],
  prepare: (hostCtx) => {
    hostCtx.on('subagent/start', () => {
      starts += 1
    })
  },
})

try {
  const names = ['copilot', 'grok', 'droid', 'opencode']
  const tools = ctx.tools.getAll().filter(tool => names.some(name => tool.name === `subagent_${name}`))
  process.stdout.write(`${JSON.stringify({
    providers: names.filter(name => ctx.subagents.getProvider(name) !== undefined),
    tools: tools.map(tool => tool.name).sort(),
    starts,
  })}\n`)
} finally {
  await ctx.fiber.dispose()
}
