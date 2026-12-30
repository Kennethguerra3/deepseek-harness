/**
 * Answer text handed from a run to one reader while the child writes it.
 *
 * @module @deepseek-ai/dsh-subagent-acp/text-queue
 */

/** Text in arrival order for one reader; closing ends the reader once it has what was queued before. */
export class TextQueue implements AsyncIterable<string> {
  private readonly items: string[] = []
  private closed = false
  private wake: PromiseWithResolvers<undefined> | undefined

  /**
   * Queue one piece of text.
   * @param text - the piece; empty text, and text after {@link close}, is dropped.
   */
  push(text: string): void {
    if (this.closed || text.length === 0) return
    this.items.push(text)
    this.wake?.resolve(undefined)
  }

  /** End the reader after the text already queued. */
  close(): void {
    this.closed = true
    this.wake?.resolve(undefined)
  }

  /**
   * Read the text; pieces that arrive while the reader is busy are joined into one item.
   * @returns the reader; a second reader shares the same queue.
   */
  async* [Symbol.asyncIterator](): AsyncGenerator<string, void> {
    for (;;) {
      if (this.items.length > 0) {
        yield this.items.splice(0).join('')
      } else if (this.closed) {
        return
      } else {
        this.wake = Promise.withResolvers<undefined>()
        await this.wake.promise
        this.wake = undefined
      }
    }
  }
}
