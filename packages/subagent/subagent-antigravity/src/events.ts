/**
 * Reader of the newline-delimited JSON events that `agy --output-format stream-json` prints: one `init` before any
 * model request, `step_update` events while the agent works, and one `result` at the end of the turn.
 *
 * @module @deepseek-ai/dsh-subagent-antigravity/events
 */

import { StringDecoder } from 'node:string_decoder'
import type { Readable } from 'node:stream'
import { z } from 'zod'
import type { SubagentUsage } from '@deepseek-ai/dsh-subagent'
import { AntigravityRunError, type AntigravityFailureFacts } from './failure.ts'
import { forbiddenToolUse, toolStep } from './read-only.ts'

/** Step type of the assistant's own text, as opposed to tool calls and bookkeeping. */
const AGENT_RESPONSE = 'agent_response'

const envelope = z.object({ event: z.string() })
const init = z.object({ init: z.object({ permission_mode: z.string() }) })
const stepUpdate = z.object({ step_update: z.object({ step_type: z.string(), text_delta: z.string().optional() }) })
const readOnlyStep = z.object({ step_update: toolStep })
const textStep = z.object({ step_update: z.object({ step_index: z.number() }) })
const runResult = z.object({
  result: z.object({
    status: z.string(), response: z.string().optional(), error: z.string().optional(), usage: z.unknown().optional(),
  }),
})
/** Token counts of a `result` event; a count that is not a number is left out and does not fail the run. */
const resultUsage = z.object({ input_tokens: z.unknown().optional(), output_tokens: z.unknown().optional() })

/**
 * The counts of a result's `usage` that are numbers. Settlement keeps only the ones that are token counts.
 * @param usage - the `usage` of a `result` event, in any shape.
 * @returns the numeric input and output counts, or undefined when neither is a number.
 */
function numericUsage(usage: unknown): SubagentUsage | undefined {
  const parsed = resultUsage.safeParse(usage)
  if (!parsed.success) return undefined
  const { input_tokens: inputTokens, output_tokens: outputTokens } = parsed.data
  const counts: SubagentUsage = {
    ...typeof inputTokens === 'number' ? { inputTokens } : {},
    ...typeof outputTokens === 'number' ? { outputTokens } : {},
  }
  return Object.keys(counts).length === 0 ? undefined : counts
}

/** The end of a turn as the CLI reported it. */
export interface AntigravityResult {
  /** `SUCCESS`, or why the turn ended without one. */
  readonly status: string
  /** The agent's answer; empty when it gave none. */
  readonly response: string
  /** The CLI's own error text, which can name local paths and accounts; for the Host log only. */
  readonly error: string | undefined
  /**
   * The turn's numeric token counts from the result's `usage`, undefined when it has none; settlement keeps the ones
   * that are token counts. `input_tokens` leaves out the prompt tokens read from cache, which the CLI reports as
   * `cache_read_tokens`.
   */
  readonly usage: SubagentUsage | undefined
}

/** How much of a run's output the reader holds at once, in UTF-16 code units. */
export interface AntigravityOutputLimits {
  /** Longest event line. */
  readonly maxEventLength: number
  /** Longest text of one assistant response, streamed or in the result. */
  readonly maxAnswerLength: number
}

/** The events of one headless run, read in order as its caller asks for them. */
export class AntigravityEvents {
  private readonly lines: AsyncGenerator<string, void>
  private stage: AntigravityFailureFacts['stage'] = 'initialize'
  private answer = { step: -1, text: '' }
  private reported: SubagentUsage | undefined

  /**
   * @param stdout - standard output of the CLI process.
   * @param limits - bounds of what the reader holds.
   * @param readOnly - whether a step that uses a tool outside the read-only list fails the turn.
   */
  constructor(stdout: Readable, private readonly limits: AntigravityOutputLimits, private readonly readOnly: boolean) {
    this.lines = this.readLines(stdout)
  }

  /**
   * Text of the latest assistant response the CLI printed, complete or not.
   * @returns the text; empty when it printed none.
   */
  text(): string {
    return this.answer.text
  }

  /**
   * Numeric token counts of the result the reader read, successful or not.
   * @returns the counts, or undefined before the result and when it reported no numeric count.
   */
  usage(): SubagentUsage | undefined {
    return this.reported
  }

  /**
   * Read until the CLI reports that the session is ready; no model request has been made then.
   * @returns the permission mode the `init` event reports, or undefined when it reports none.
   * @throws {AntigravityRunError} when the CLI refuses the run, starts working before it reports the session, or
   *   its output ends or breaks first.
   */
  async initialized(): Promise<string | undefined> {
    while (true) {
      const { event, json } = await this.next()
      if (event === 'init') {
        this.stage = 'turn'
        return init.safeParse(json).data?.init.permission_mode
      }
      if (event === 'result') {
        const { status, error } = this.resultOf(json)
        throw this.failure('product-error', error, status)
      }
      if (event === 'step_update') throw this.failure('protocol', 'the CLI reported a step before its session')
    }
  }

  /**
   * Read until the turn ends.
   * @returns the result the CLI reported, successful or not.
   * @throws {AntigravityRunError} when the output ends, breaks, or exceeds a limit first, or a read-only run uses a
   *   tool it must not.
   */
  async result(): Promise<AntigravityResult> {
    while (true) {
      const { event, json } = await this.next()
      if (event === 'result') {
        const result = this.resultOf(json)
        this.assertAnswerLength(result.response)
        return result
      }
      // The CLI adds event kinds between versions; one this reader does not name carries no answer.
      if (event === 'step_update') this.collect(json)
    }
  }

  private failure(category: AntigravityFailureFacts['category'], cause?: unknown, status?: string): AntigravityRunError {
    return new AntigravityRunError({ stage: this.stage, category, status }, cause)
  }

  /** Lines of the output, without their terminator; a last line without one is kept. */
  private async* readLines(input: Readable): AsyncGenerator<string, void> {
    const decoder = new StringDecoder('utf8')
    let pending = ''
    for await (const chunk of input) {
      const parts = (typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer)).split('\n')
      const rest = parts.pop() as string
      for (const part of parts) {
        yield this.joinLine(pending, part)
        pending = ''
      }
      pending = this.joinLine(pending, rest)
    }
    if (pending.length > 0) yield pending
  }

  private joinLine(start: string, part: string): string {
    if (start.length + part.length > this.limits.maxEventLength) throw this.failure('output-limit')
    return start + part
  }

  /** The next event, with its kind checked and its payload left to the caller. */
  private async next(): Promise<{ event: string; json: unknown }> {
    while (true) {
      const line = await this.lines.next()
      if (line.done === true) throw this.failure('process')
      if (line.value.trim().length === 0) continue
      let json: unknown
      try {
        json = JSON.parse(line.value)
      } catch (error: unknown) {
        throw this.failure('protocol', error)
      }
      return { event: this.parse(envelope, json).event, json }
    }
  }

  private parse<T>(schema: z.ZodType<T>, json: unknown): T {
    const parsed = schema.safeParse(json)
    if (!parsed.success) throw this.failure('protocol', parsed.error)
    return parsed.data
  }

  private resultOf(json: unknown): AntigravityResult {
    const { status, response, error, usage } = this.parse(runResult, json).result
    this.reported = numericUsage(usage)
    return { status, response: response ?? '', error, usage: this.reported }
  }

  private collect(json: unknown): void {
    if (this.readOnly) {
      const used = forbiddenToolUse(this.parse(readOnlyStep, json).step_update)
      if (used !== undefined) throw this.failure('read-only', `a read-only run used ${used}`)
    }
    const { step_type, text_delta } = this.parse(stepUpdate, json).step_update
    // Only a text step needs an index; the CLI may omit it from the steps this reader ignores.
    if (step_type !== AGENT_RESPONSE || text_delta === undefined) return
    const { step_index } = this.parse(textStep, json).step_update
    const text = step_index === this.answer.step ? this.answer.text + text_delta : text_delta
    this.assertAnswerLength(text)
    // A later response that has printed only whitespace so far does not replace the text before it.
    if (text.trim().length > 0) this.answer = { step: step_index, text }
  }

  private assertAnswerLength(text: string): void {
    if (text.length > this.limits.maxAnswerLength) throw this.failure('output-limit')
  }
}
