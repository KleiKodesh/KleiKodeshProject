/**
 * Library-quote autocomplete as ghost text: the logic of VS Code's inline completions (src/vs/editor/contrib/
 * inlineCompletions/browser: model/inlineCompletionsModel.ts, model/inlineCompletionsSource.ts,
 * controller/inlineCompletionsController.ts), without the DOM (useFastDocViewInlineCompletion.ts draws it).
 *
 * - A change triggers a fetch after a debounce (inlineCompletionsSource.fetch: `wait(debounceValue, token)`); every
 *   trigger cancels the one before (`_updateOperation.clear()` disposes its CancellationTokenSource): one in flight.
 * - An answer for another text than the current one is dropped (the service echoes `text`).
 * - Typing the shown suggestion's own next letters keeps the rest shown, no new request (VS Code keeps a completion
 *   while the typed text still matches it).
 * - Accept next word = inlineCompletionsModel.acceptNextWord's index rule.
 */

/** Letters, marks, digits and the Hebrew quote signs: the "word definition" acceptNextWord matches. */
const WORD = /[\p{L}\p{M}\p{N}'"\u05F3\u05F4]+/u

/**
 * The ghost text for `text` (the paragraph before the caret) and the service's `words`: joined with spaces; when the
 * text ends mid-word, the first word is that whole word and only its remaining letters show. '' = nothing to show.
 */
export function ghostTextFor(text: string, words: readonly string[]): string {
  if (words.length === 0) return ''
  const joined = words.join(' ')
  const partial = /\S+$/.exec(text)?.[0] ?? ''
  if (!partial) return joined
  if (!words[0]!.startsWith(partial)) return ''
  return joined.slice(partial.length)
}

/** inlineCompletionsModel.acceptNextWord: how many of `ghost`'s characters "accept next word" takes. */
export function acceptNextWordLength(ghost: string): number {
  const m1 = WORD.exec(ghost)
  let until = m1 ? (m1.index === 0 ? m1[0].length : m1.index) : ghost.length
  const m2 = /\s+/.exec(ghost)
  if (m2 && m2.index + m2[0].length < until) until = m2.index + m2[0].length
  return until
}

export interface InlineCompletionShown {
  /** The paragraph's text before the caret it was shown for. */
  text: string
  /** The grey text after the caret. */
  ghost: string
}

export interface InlineQuoteCompletionDeps {
  /** The text before the caret now, or null (no collapsed caret, a selection, the caret not at the paragraph's end). */
  readText: () => Promise<string | null>
  fetch: (text: string, signal: AbortSignal) => Promise<{ words: string[]; text: string }>
  /** The ghost to draw (null: hide). */
  show: (shown: InlineCompletionShown | null) => void
  debounceMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

/** The controller: triggers, the one request, the shown suggestion. */
export class InlineQuoteCompletion {
  private shown: InlineCompletionShown | null = null
  private timer: unknown = null
  private request: AbortController | null = null
  private readonly debounceMs: number
  private readonly setTimer: (run: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  constructor(private readonly deps: InlineQuoteCompletionDeps) {
    this.debounceMs = deps.debounceMs ?? 50
    this.setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms))
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  get current(): InlineCompletionShown | null { return this.shown }

  /**
   * `typed` was typed at the caret (null: another change - a deletion, a paste). Typing the ghost's own next letters
   * keeps the rest shown with no request; anything else hides it and fetches again after the debounce.
   */
  changed(typed: string | null): void {
    const shown = this.shown
    if (shown && typed && shown.ghost.startsWith(typed)) {
      this.cancel()
      const ghost = shown.ghost.slice(typed.length)
      this.setShown(ghost ? { text: shown.text + typed, ghost } : null)
      if (!ghost) this.trigger()   // the whole suggestion typed: as an accept, ask for what follows
      return
    }
    this.setShown(null)
    this.trigger()
  }

  /** A fetch after the debounce (`delayMs` 0: VS Code's noDelay after an accept), cancelling the pending one. */
  trigger(delayMs = this.debounceMs): void {
    this.cancel()
    this.timer = this.setTimer(() => { this.timer = null; void this.fetchNow() }, delayMs)
  }

  /** Hidden and nothing pending (Esc, a caret move, blur). */
  hide(): void {
    this.cancel()
    this.setShown(null)
  }

  /** Tab: the whole ghost, hidden now; the caller inserts it as one edit, then calls trigger(0). */
  takeAll(): string | null {
    const ghost = this.shown?.ghost ?? null
    this.hide()
    return ghost
  }

  /** Ctrl+Right: the next word of the ghost; the rest stays shown (all taken: as takeAll). */
  takeNextWord(): string | null {
    const shown = this.shown
    if (!shown) return null
    const length = acceptNextWordLength(shown.ghost)
    if (length >= shown.ghost.length) return this.takeAll()
    const part = shown.ghost.slice(0, length)
    this.cancel()
    this.setShown({ text: shown.text + part, ghost: shown.ghost.slice(length) })
    return part
  }

  dispose(): void { this.hide() }

  private cancel(): void {
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null }
    this.request?.abort()
    this.request = null
  }

  private setShown(shown: InlineCompletionShown | null): void {
    this.shown = shown
    this.deps.show(shown)
  }

  private async fetchNow(): Promise<void> {
    const request = new AbortController()
    this.request = request
    try {
      const text = await this.deps.readText()
      if (request.signal.aborted || text === null || !text.trim()) return
      const answer = await this.deps.fetch(text, request.signal)
      if (request.signal.aborted || answer.text !== text) return        // stale: another change came since
      const ghost = ghostTextFor(text, answer.words)
      this.setShown(ghost ? { text, ghost } : null)
    } catch (error) {
      if (!request.signal.aborted) console.error('[FastDocView] autocomplete request failed', error)
    } finally {
      if (this.request === request) this.request = null
    }
  }
}
