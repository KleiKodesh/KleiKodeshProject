/**
 * Library-quote autocomplete as ghost text: the logic of VS Code's inline completions (src/vs/editor/contrib/
 * inlineCompletions/browser: model/inlineCompletionsModel.ts, model/inlineCompletionsSource.ts,
 * model/inlineCompletionIsVisible.ts, model/computeGhostText.ts, controller/inlineCompletionsController.ts), without the
 * DOM (useFastDocViewInlineCompletion.ts lays it out inside the line).
 *
 * - A change triggers a fetch after a debounce (inlineCompletionsSource.fetch: `wait(debounceValue, token)`); every
 *   trigger cancels the one before (`_updateOperation.clear()` disposes its CancellationTokenSource): one in flight.
 * - An answer for another text than the current one is dropped (the service echoes `text`).
 * - The suggestion is an edit: it replaces the word the caret is in - from the typed part before the caret to the word's
 *   end after it - by the quote's words. It shows only while inlineCompletionIsVisible holds: the text before the caret
 *   still starts the suggestion and the word's letters after the caret are a subsequence of the suggestion's rest
 *   (filters.ts matchesSubString). Its ghost is computeGhostText's in the default 'subwordSmart' mode: the suggestion's
 *   inserted pieces at their places in the line, none before the caret.
 * - Typing the suggestion's own next letters keeps it shown with no new request (InlineCompletionsModel keeps a
 *   completion while it is still visible at the new caret).
 * - Accept next word = inlineCompletionsModel._acceptNext / acceptNextWord: of the first part only.
 */

/** Letters, marks, digits and the Hebrew quote signs: the "word definition" acceptNextWord matches. */
const WORD = /[\p{L}\p{M}\p{N}'"\u05F3\u05F4]+/u

/** filters.ts matchesSubString: `word`'s characters in order inside `against` (case ignored); their indexes, or null. */
export function matchesSubString(word: string, against: string): number[] | null {
  if (word.length > against.length) return null
  const a = word.toLowerCase(), b = against.toLowerCase()
  const found: number[] = []
  let j = 0
  for (let i = 0; i < a.length; i++, j++) {
    while (j < b.length && b[j] !== a[i]) j++
    if (j === b.length) return null
    found.push(j)
  }
  return found
}

/** A piece of ghost text: `text` laid out `offset` characters after the caret (VS Code's GhostTextPart, column - caret). */
export interface GhostPart { offset: number; text: string }

/**
 * The ghost of `suggestion` (begun at `start` in the text before the caret) with the caret between `before` and `after`,
 * or null where VS Code shows none: the typed part no longer starts it (inlineCompletionIsVisible's filterTextBefore), the
 * word's letters after the caret are not in its rest in order (matchesSubString), or nothing is left to insert
 * (`minimizedReplacement.isEmpty`). `replaced`: how many characters after the caret the edit replaces (the word's rest).
 */
export function ghostOf(before: string, after: string, suggestion: string, start: number): { parts: GhostPart[]; replaced: number; text: string } | null {
  if (start < 0 || start > before.length) return null
  const typed = before.slice(start)
  if (!suggestion.startsWith(typed)) return null
  const text = suggestion.slice(typed.length)
  const wordAfter = /^\S*/.exec(after)![0]
  const matched = matchesSubString(wordAfter, text)
  if (!matched) return null
  // the unmatched runs of the rest are the inserted pieces, each where the line's next matched character stands
  const parts: GhostPart[] = []
  let from = 0
  for (let k = 0; k <= matched.length; k++) {
    const to = k < matched.length ? matched[k]! : text.length
    if (to > from) parts.push({ offset: k, text: text.slice(from, to) })
    from = to + 1
  }
  return parts.length > 0 ? { parts, replaced: wordAfter.length, text } : null
}

/** inlineCompletionsModel.acceptNextWord: how many of `ghost`'s characters "accept next word" takes. */
export function acceptNextWordLength(ghost: string): number {
  const m1 = WORD.exec(ghost)
  let until = m1 ? (m1.index === 0 ? m1[0].length : m1.index) : ghost.length
  const m2 = /\s+/.exec(ghost)
  if (m2 && m2.index + m2[0].length < until) until = m2.index + m2[0].length
  return until
}

/** The paragraph around the caret: its text before and after it. */
export interface CaretText {
  before: string
  after: string
  /** The text before `before` (the paragraph before, the line's start): where a quote's source may be named. */
  context?: string
}

export interface InlineCompletionShown extends CaretText {
  /** The quote's words joined, from `start` in `before` on. */
  suggestion: string
  start: number
  /** The ghost text's pieces after the caret. */
  parts: GhostPart[]
  /** Characters after the caret the edit replaces (the caret word's rest). */
  replaced: number
  /** What the edit puts in place of the caret..replaced range. */
  text: string
}

/**
 * An accept: `skip` characters after the caret kept, then `replaced` characters there become `text` (one edit, its own undo
 * step). The line's own characters are never typed again (a run's formatting, a note mark among them, stay).
 */
export interface InlineCompletionTake { skip: number; replaced: number; text: string }

export interface InlineQuoteCompletionDeps {
  /** The paragraph's text around the caret now, or null (no collapsed caret, a selection). */
  readText: () => Promise<CaretText | null>
  fetch: (text: string, signal: AbortSignal, context?: string) => Promise<{ words: string[]; text: string }>
  /** The ghost to lay out (null: hide). */
  show: (shown: InlineCompletionShown | null) => void
  debounceMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

function shownOf(before: string, after: string, suggestion: string, start: number): InlineCompletionShown | null {
  const ghost = ghostOf(before, after, suggestion, start)
  return ghost ? { before, after, suggestion, start, ...ghost } : null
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
   * `typed` was typed at the caret (null: another change - a deletion, a paste). A suggestion still visible after the typed
   * letters stays shown with no request; anything else hides it and fetches again after the debounce.
   */
  changed(typed: string | null): void {
    const shown = this.shown
    if (shown && typed) {
      const next = shownOf(shown.before + typed, shown.after, shown.suggestion, shown.start)
      if (next) { this.cancel(); this.setShown(next); return }
    }
    // anything else, the whole suggestion typed too (as an accept): ask for what follows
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

  /** Tab: the whole edit, hidden now; the caller makes it as one edit, then calls trigger(0). */
  takeAll(): InlineCompletionTake | null {
    const shown = this.shown
    this.hide()
    if (!shown) return null
    // one part: only it is typed, where it stands; parts between kept letters: the word's rest replaced (VS Code's edit)
    const only = shown.parts.length === 1 ? shown.parts[0]! : null
    return only ? { skip: only.offset, replaced: 0, text: only.text } : { skip: 0, replaced: shown.replaced, text: shown.text }
  }

  /**
   * Ctrl+Right (_acceptNext 'word'): the next word of the first part, typed where that part stands (the line's text up to
   * it kept, the caret after it); the rest stays shown. The first part taken whole and the only one: as takeAll.
   */
  takeNextWord(): InlineCompletionTake | null {
    const shown = this.shown
    if (!shown) return null
    const first = shown.parts[0]!
    const length = acceptNextWordLength(first.text)
    if (length >= first.text.length && shown.parts.length === 1) return this.takeAll()
    const kept = shown.after.slice(0, first.offset)
    const take = { skip: first.offset, replaced: 0, text: first.text.slice(0, length) }
    this.cancel()
    this.setShown(shownOf(shown.before + kept + take.text, shown.after.slice(first.offset), shown.suggestion, shown.start))
    return take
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
      const around = await this.deps.readText()
      if (request.signal.aborted || around === null || !around.before.trim()) return
      const answer = await this.deps.fetch(around.before, request.signal, around.context)
      if (request.signal.aborted || answer.text !== around.before || answer.words.length === 0) return   // stale or none
      const start = around.before.length - (/\S+$/.exec(around.before)?.[0].length ?? 0)
      this.setShown(shownOf(around.before, around.after, answer.words.join(' '), start))
    } catch (error) {
      if (!request.signal.aborted) console.error('[FastDocView] autocomplete request failed', error)
    } finally {
      if (this.request === request) this.request = null
    }
  }
}
