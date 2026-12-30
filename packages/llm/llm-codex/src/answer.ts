/**
 * The answer text of one Codex run, on its way from the app-server's notifications to the reader of the driver's
 * events. Codex writes whenever its model does; the reader takes text when it is ready, so pieces that arrive in
 * between are joined.
 *
 * @module @deepseek-ai/dsh-llm-codex/answer
 */

/** Answer text kept until the reader takes it, bounded by a limit on the whole answer. */
export class AnswerStream implements AsyncIterable<string> {
  private unread = ''
  private received = 0
  private closed = false
  private overLimit = false
  private waiting: PromiseWithResolvers<void> | undefined

  /** @param limit - most answer text accepted, in UTF-16 code units. */
  constructor(private readonly limit: number) {}

  /**
   * Add a piece of the answer. Nothing more is kept once the stream is closed or the answer passed the limit.
   * @param text - the piece, as Codex wrote it.
   */
  write(text: string): void {
    if (this.closed || this.overLimit) return
    this.received += text.length
    if (this.received > this.limit) this.overLimit = true
    else this.unread += text
    this.wake()
  }

  /** No more text follows: the reader receives the unread text, then the end. */
  close(): void {
    this.closed = true
    this.wake()
  }

  /**
   * Tell whether the answer passed the limit; the reader then stops after the text kept before it.
   * @returns true once a piece passed the limit.
   */
  exceeded(): boolean {
    return this.overLimit
  }

  /** @returns the text in the order Codex wrote it, ending when the stream closes or the answer passes the limit. */
  async* [Symbol.asyncIterator](): AsyncGenerator<string, void> {
    for (;;) {
      if (this.unread.length > 0) {
        const text = this.unread
        this.unread = ''
        yield text
        continue
      }
      if (this.closed || this.overLimit) return
      this.waiting = Promise.withResolvers<void>()
      await this.waiting.promise
    }
  }

  private wake(): void {
    const waiting = this.waiting
    this.waiting = undefined
    waiting?.resolve()
  }
}
