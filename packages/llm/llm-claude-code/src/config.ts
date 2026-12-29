/** Claude Code route configuration and its one explicit resolve step. */
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { reservedEnvironmentName } from './environment.ts'

/** Whether Claude Code returns a summary of the model's reasoning or leaves reasoning blocks empty. */
export const THINKING_DISPLAYS = ['summarized', 'omitted'] as const

/** One {@link THINKING_DISPLAYS} value. */
export type ThinkingDisplay = typeof THINKING_DISPLAYS[number]

/** Deployment-owned display name, CLI location, child environment, time limits, and model metadata of the Claude Code route. */
export interface Config {
  /** Provider name shown in the model picker. */
  displayName?: string
  /** Path of the Claude Code executable; omitted to use the one the Agent SDK installs. */
  executable?: string
  /**
   * Environment entries layered over the credential-scrubbed parent environment of the CLI process. A name that
   * redirects requests or their sign-in, or that this route sets itself, is rejected at load.
   */
  env?: Record<string, string>
  /** Whether requests ask for summarized reasoning text on models with adaptive thinking. */
  thinkingDisplay?: ThinkingDisplay
  /** Context window, in tokens, of a model Claude Code lists without the 1M marker. */
  contextWindow?: number
  /** Context window, in tokens, of a model Claude Code lists with the `[1m]` marker. */
  extendedContextWindow?: number
  /** Age in milliseconds after which the model picker, or the next request, asks Claude Code for its model list and account again. */
  modelsMaxAgeMs?: number
  /** Longest wait in milliseconds for Claude Code to report its model list and account. */
  discoveryTimeoutMs?: number
  /** Longest silence in milliseconds between two messages of a streaming response. */
  streamIdleTimeoutMs?: number
  /** Grace in milliseconds between the termination tiers of a Claude Code process. */
  disposeGraceMs?: number
}

const DEFAULT_DISPLAY_NAME = 'Claude Code (subscription)'
const DEFAULT_CONTEXT_WINDOW = 200_000
const DEFAULT_EXTENDED_CONTEXT_WINDOW = 1_000_000
const DEFAULT_MODELS_MAX_AGE_MS = 600_000
const DEFAULT_DISCOVERY_TIMEOUT_MS = 30_000
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000
const DEFAULT_DISPOSE_GRACE_MS = 2_000

export const Config: z<Config> = z.object({
  displayName: z.string().min(1).default(DEFAULT_DISPLAY_NAME),
  executable: z.string().min(1),
  env: z.dict(z.string().role('secret')).default({}),
  thinkingDisplay: z.union([...THINKING_DISPLAYS]).default('summarized'),
  contextWindow: z.number().default(DEFAULT_CONTEXT_WINDOW),
  extendedContextWindow: z.number().default(DEFAULT_EXTENDED_CONTEXT_WINDOW),
  modelsMaxAgeMs: z.number().default(DEFAULT_MODELS_MAX_AGE_MS),
  discoveryTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_DISCOVERY_TIMEOUT_MS),
  streamIdleTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_STREAM_IDLE_TIMEOUT_MS),
  disposeGraceMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_DISPOSE_GRACE_MS),
})

/** One validated configuration of the Claude Code route. */
export interface ResolvedConfig {
  readonly displayName: string
  readonly executable: string | undefined
  readonly env: Readonly<Record<string, string>>
  readonly thinkingDisplay: ThinkingDisplay
  readonly contextWindow: number
  readonly extendedContextWindow: number
  readonly modelsMaxAgeMs: number
  readonly discoveryTimeoutMs: number
  readonly streamIdleTimeoutMs: number
  readonly disposeGraceMs: number
}

function invalid(message: string): Error {
  return /* plain-error: plugin configuration is rejected at composition, where no request failure owner exists. */ new Error(`llm-claude-code: ${message}`)
}

function positiveInteger(field: string, value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw invalid(`${field} must be a positive integer, got ${String(value)}`)
  return value
}

function timerDelay(field: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
    throw invalid(`${field} must be a positive number no greater than ${MAX_TIMER_DELAY_MS}, got ${String(value)}`)
  }
  return value
}

/**
 * The one explicit resolve step from plugin configuration to validated facts.
 * @param config - plugin Config, parsed or supplied directly by a composition.
 * @returns every field with its default applied and its bound checked.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  const modelsMaxAgeMs = config.modelsMaxAgeMs ?? DEFAULT_MODELS_MAX_AGE_MS
  if (!Number.isFinite(modelsMaxAgeMs) || modelsMaxAgeMs < 0) {
    throw invalid(`modelsMaxAgeMs must be a non-negative number, got ${String(modelsMaxAgeMs)}`)
  }
  const env = { ...config.env }
  const reserved = Object.keys(env).find(reservedEnvironmentName)
  if (reserved !== undefined) {
    throw invalid(`env must not set ${reserved}: it would redirect requests away from the subscription or replace a value this route sets`)
  }
  return {
    displayName: config.displayName ?? DEFAULT_DISPLAY_NAME,
    executable: config.executable,
    env,
    thinkingDisplay: config.thinkingDisplay ?? 'summarized',
    contextWindow: positiveInteger('contextWindow', config.contextWindow ?? DEFAULT_CONTEXT_WINDOW),
    extendedContextWindow: positiveInteger('extendedContextWindow', config.extendedContextWindow ?? DEFAULT_EXTENDED_CONTEXT_WINDOW),
    modelsMaxAgeMs,
    discoveryTimeoutMs: timerDelay('discoveryTimeoutMs', config.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS),
    streamIdleTimeoutMs: timerDelay('streamIdleTimeoutMs', config.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS),
    disposeGraceMs: timerDelay('disposeGraceMs', config.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS),
  }
}
