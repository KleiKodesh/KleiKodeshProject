/**
 * Inputs replayed in order, one at a time, each only once the editor is idle (no caret waiting for a new row, no edit
 * running): keys typed while an Enter's new row was still mounting, or while a notebook just made was being shown.
 * Each replayed input may make the editor busy again (an Enter waits for its row): the next waits for that.
 */
export class FastDocViewInputReplay<T> {
  private readonly queue: T[] = []
  private running = false
  /** The input taken out of the queue last, while the replay runs. */
  private taken: T | null = null
  /** True while an input is being typed by the replay (its own events are not queued again). */
  typingNow = false

  constructor(
    private readonly isBusy: () => boolean,
    private readonly nextFrame: () => Promise<unknown>,
    private readonly type: (input: T) => void,
    /** Inputs came to wait, or were taken. */
    private readonly onQueue: () => void = () => {},
  ) {}

  /** Inputs still to replay (a new key waits behind them). */
  get pending(): boolean {
    return this.queue.length > 0 || this.running
  }

  /** Inputs not taken yet. */
  get waiting(): boolean {
    return this.queue.length > 0
  }

  /** One of them, the one being typed or waited for too, is so. */
  some(is: (input: T) => boolean): boolean {
    return this.queue.some(is) || (this.running && this.taken !== null && is(this.taken))
  }

  push(...inputs: T[]): void {
    this.queue.push(...inputs)
    this.onQueue()
    this.drain().catch((error) => console.error('[FastDocView] replaying typed keys failed', error))
  }

  /** Takes every input still queued (dropped, or made another way: the page closing). */
  takeAll(): T[] {
    const taken = this.queue.splice(0)
    this.onQueue()
    return taken
  }

  private async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.length > 0) {
        while (this.isBusy()) await this.nextFrame()
        if (this.queue.length === 0) break      // taken meanwhile (takeAll)
        const input = this.taken = this.queue.shift()!
        this.typingNow = true
        try {
          this.type(input)
        } catch (error) {
          console.error('[FastDocView] a replayed key failed; the rest still replay', input, error)
        } finally {
          this.typingNow = false
          this.onQueue()
        }
      }
    } finally {
      this.running = false
      this.taken = null
    }
  }
}
