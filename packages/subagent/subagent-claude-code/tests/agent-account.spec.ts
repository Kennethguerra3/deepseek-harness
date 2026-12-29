/**
 * The provider's registration with `ctx.agentAccounts`, and a failed start or run explained with the sign-in command
 * while the CLI reports no sign-in.
 */

import type { Options, Query, SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import AgentAccounts, { AgentAccountError } from '@deepseek-ai/dsh-agent-accounts'
import { CLAUDE_CODE_CONFIG_DIR_VARIABLE, claudeCodeExecutable } from '@deepseek-ai/dsh-agent-accounts/claude-code'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { ScriptedSubprocess, type ScriptedStatusProcess } from '../../agent-accounts/tests/scripted-subprocess.ts'
import { externalTestParent } from '../../subagent/tests/external-activation-helpers.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import * as claudeCode from '../src/index.ts'
import {
  DEFAULT_CLAUDE_CODE_PERMISSION_MODE, isClaudeCodeFailure, startClaudeCodeRun, type ClaudeCodeRunSpec,
} from '../src/run.ts'

const queryMock = vi.hoisted(() => vi.fn<(params: { prompt: string; options: Options }) => Query>())

vi.mock('@anthropic-ai/claude-agent-sdk', async importOriginal => ({
  ...await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>(),
  query: queryMock,
}))

beforeEach(() => { vi.stubEnv(CLAUDE_CODE_CONFIG_DIR_VARIABLE, undefined) })

afterEach(() => {
  queryMock.mockReset()
  vi.unstubAllEnvs()
})

const SIGNED_OUT_MESSAGE = 'Claude Code is not signed in. Ask the user to sign in with `claude auth login` in a terminal; '
  + 'do not run it yourself.'
const CONFIG_DIR_SENTENCE = ' Subagent runs have `CLAUDE_CONFIG_DIR` set, so the sign-in must use the same value.'
const INVALID_RESULT = 'Product subagent failure (product: Claude Code; stage: query-run; category: invalid-result)'

/** The result the CLI reports when a turn fails, as a signed-out CLI does. */
function failedTurn(): SDKResultMessage {
  return { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in' } as SDKResultMessage
}

function answer(): SDKResultMessage {
  return { type: 'result', subtype: 'success', is_error: false, result: 'done' } as SDKResultMessage
}

/** Publish the CLI process through the SDK's spawn hook, then stream `messages`; `undefined` makes the start fail. */
function sdkRun(messages: readonly SDKMessage[] | undefined): void {
  queryMock.mockImplementation(({ options }) => {
    if (messages === undefined) throw new Error('the SDK stops here')
    const streamed = messages
    options.spawnClaudeCodeProcess!({
      command: '/sdk/claude', args: [], cwd: options.cwd!, env: options.env!, signal: options.abortController!.signal,
    })
    async function* stream(): AsyncGenerator<SDKMessage, void> {
      yield* streamed
    }
    return Object.assign(stream(), { close: () => {} }) as Query
  })
}

const SIGNED_OUT = JSON.stringify({ loggedIn: false, authMethod: 'none' })

async function harness(reply: string, accounts = true) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(ScriptedSubprocess)
  const subprocess = ctx.get('subprocess') as ScriptedSubprocess
  const statusChecks: ScriptedStatusProcess[] = []
  subprocess.respond = (process) => {
    // Only status commands answer; the CLI process of a run stays alive until the run disposes it.
    if (!process.spec.argv.includes('auth')) return
    statusChecks.push(process)
    process.reply({ stdout: reply, exitCode: reply.includes('"loggedIn":false') ? 1 : 0 })
  }
  const registry = accounts ? ctx.plugin(AgentAccounts, {}) : undefined
  await registry?.await()
  const fiber = await ctx.plugin(claudeCode, { providerName: 'claude-work', env: { CLAUDE_CONFIG_DIR: '/work' } })
  const provider = ctx.subagents.getProvider('claude-work')!
  const start = async (text = 'do the task') => provider.start!({
    prompt: [{ type: 'text', text }],
    parent: await externalTestParent(ctx),
    signal: new AbortController().signal,
    cwd: process.cwd(),
  })
  return { ctx, subprocess, statusChecks, fiber, registry, start }
}

describe('a failed run explained by its account registration', () => {
  async function runWith(account: ClaudeCodeRunSpec['account'], turn = failedTurn()) {
    const { ctx, subprocess } = await harness(SIGNED_OUT, false)
    const errors: Error[] = []
    const spec: ClaudeCodeRunSpec = {
      cwd: process.cwd(),
      permissionMode: DEFAULT_CLAUDE_CODE_PERMISSION_MODE,
      env: {},
      disposeGraceMs: 5,
      spawn: spawnSpec => subprocess.spawn(spawnSpec),
      onError: (error) => { errors.push(error) },
      ...account === undefined ? {} : { account },
    }
    sdkRun([turn])
    const run = await startClaudeCodeRun({
      prompt: [{ type: 'text', text: 'do the task' }], parent: await externalTestParent(ctx), signal: new AbortController().signal,
    }, spec)
    onTestFinished(async () => { await run.dispose() })
    return { run, errors }
  }

  it('leads the diagnostic with the sign-in command and reports the account error with the failure as its cause', async () => {
    const signedOut = new AgentAccountError(`${SIGNED_OUT_MESSAGE}\n${INVALID_RESULT}`, 'AGENT_ACCOUNT_SIGNED_OUT')
    const explainFailure = vi.fn(async (_cause: unknown, _detail: string, _signal: AbortSignal) => signedOut)
    const { run, errors } = await runWith({ explainFailure })
    await expect(run.result).resolves.toEqual({
      output: [], diagnostic: `${SIGNED_OUT_MESSAGE}\n${INVALID_RESULT}`, stopReason: 'error',
    })
    expect(errors).toEqual([signedOut])
    expect(explainFailure).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'ClaudeCodeFailure', message: `subagent-claude-code: ${INVALID_RESULT}` }),
      INVALID_RESULT,
      expect.any(AbortSignal),
    )
  })

  it('asks for no explanation when the run reached a limit', async () => {
    const explainFailure = vi.fn(async () => undefined)
    const limited = { type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['too many turns'] } as Partial<SDKResultMessage> as SDKResultMessage
    const { run } = await runWith({ explainFailure }, limited)
    await expect(run.result).resolves.toMatchObject({ stopReason: 'error' })
    expect(explainFailure).not.toHaveBeenCalled()
  })

  it('keeps the original failure when the CLI is not signed out, or without a registration', async () => {
    for (const account of [{ explainFailure: async () => undefined }, undefined]) {
      const { run, errors } = await runWith(account)
      await expect(run.result).resolves.toEqual({ output: [], diagnostic: INVALID_RESULT, stopReason: 'error' })
      expect(errors.map(error => error.name)).toEqual(['ClaudeCodeFailure'])
    }
  })
})

describe('the provider and ctx.agentAccounts', () => {
  it('registers the CLI under the provider name with the provider environment, until the plugin unloads', async () => {
    const { ctx, subprocess, fiber } = await harness(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }))
    expect(await ctx.agentAccounts.list()).toEqual({
      accounts: [{
        id: 'claude-work', product: 'Claude Code', loginCommand: 'claude auth login',
        configDirVariable: 'CLAUDE_CONFIG_DIR', customConfigDir: true,
        status: { state: 'signed-in', method: 'subscription', plan: 'pro' },
      }],
    })
    expect(subprocess.processes[0]!.spec.argv).toEqual([claudeCodeExecutable(import.meta.url), 'auth', 'status', '--json'])
    expect(subprocess.processes[0]!.spec.env).toEqual({ CLAUDE_CONFIG_DIR: '/work' })
    await fiber.dispose()
    expect(await ctx.agentAccounts.list()).toEqual({ accounts: [] })
  })

  it('starts and completes a run without any status check, even while the status says signed out', async () => {
    const { start, statusChecks } = await harness(SIGNED_OUT)
    sdkRun([answer()])
    const run = await start()
    await expect(run.result).resolves.toEqual({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' })
    await run.dispose()
    expect(statusChecks).toHaveLength(0)
  })

  it('explains a failed start while the CLI is signed out, keeping the startup failure as the cause', async () => {
    const { start, statusChecks } = await harness(SIGNED_OUT)
    sdkRun(undefined)
    const refused = await start().then(() => undefined, (error: unknown) => error)
    if (!(refused instanceof AgentAccountError)) return expect.unreachable('expected AgentAccountError')
    expect(refused.code).toBe('AGENT_ACCOUNT_SIGNED_OUT')
    if (!isClaudeCodeFailure(refused.cause)) return expect.unreachable('expected the startup failure as the cause')
    expect(refused.message).toBe(`${SIGNED_OUT_MESSAGE}${CONFIG_DIR_SENTENCE}\n${refused.cause.message}`)
    expect(refused.cause.message).toContain('stage: query-start')
    expect(statusChecks).toHaveLength(1)
  })

  it('explains a failed run while the CLI is signed out', async () => {
    const { start } = await harness(SIGNED_OUT)
    sdkRun([failedTurn()])
    const run = await start()
    await expect(run.result).resolves.toEqual({
      output: [], diagnostic: `${SIGNED_OUT_MESSAGE}${CONFIG_DIR_SENTENCE}\n${INVALID_RESULT}`, stopReason: 'error',
    })
    await run.dispose()
  })

  it('keeps the original failure while the CLI is signed in or its status is unknown', async () => {
    for (const reply of [JSON.stringify({ loggedIn: true, authMethod: 'api_key' }), 'garbled']) {
      const { start, statusChecks } = await harness(reply)
      sdkRun(undefined)
      const failure = await start().then(() => undefined, (error: unknown) => error)
      if (!isClaudeCodeFailure(failure)) return expect.unreachable('expected the original startup failure')
      expect(failure.message).toContain('stage: query-start')
      sdkRun([failedTurn()])
      const run = await start()
      await expect(run.result).resolves.toEqual({ output: [], diagnostic: INVALID_RESULT, stopReason: 'error' })
      await run.dispose()
      expect(statusChecks).toHaveLength(2)
    }
  })

  it('does not check for a rejected task, without the registry, or after the registry unloads', async () => {
    const withRegistry = await harness(SIGNED_OUT)
    await expect(withRegistry.start(' ')).rejects.toThrow('the one-shot task must not be empty')
    expect(withRegistry.statusChecks).toHaveLength(0)

    sdkRun(undefined)
    const without = await harness(SIGNED_OUT, false)
    await expect(without.start()).rejects.toThrow('stage: query-start')
    expect(without.statusChecks).toHaveLength(0)

    const unloaded = await harness(SIGNED_OUT)
    await unloaded.registry!.dispose()
    await expect(unloaded.start()).rejects.toThrow('stage: query-start')
    expect(unloaded.statusChecks).toHaveLength(0)
  })
})
