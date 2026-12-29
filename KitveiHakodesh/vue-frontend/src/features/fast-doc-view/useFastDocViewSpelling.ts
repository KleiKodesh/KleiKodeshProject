/**
 * Spell checking in editing mode (notebooks): Windows' own checker through the service (Core SpellCheck - the
 * browser's checker has no Hebrew). Only the MOUNTED rows are checked and underlined (WINDOWED), and of them only those whose
 * drawing changed since (a moment after typing rests; LibreOffice layact.cxx SwLayIdle::DoIdleJob_: only a paragraph that
 * IsWrongDirty): its text is asked about if it is not known here, and its misspelled words are drawn with the CSS Custom
 * Highlight API (no DOM change, so the editor's text reading is untouched).
 *
 * The word the caret is in, its two ends included, is not underlined until the caret leaves it (LibreOffice wrong.cxx
 * SwWrongList::Fresh: "so that the user is not annoyed while typing"); then at once, from the answer already here. As there:
 * with text selected no word is left out (layact.cxx SwLayIdle::DoIdleJob_ gives a place only for a cursor without a mark), a caret
 * at the paragraph's start is in no word (txtedt.cxx SwTextFrame::AutoSpell_: !nActPos), another window coming to the front changes
 * nothing, the caret is still in the word (DoIdleJob_ asks the cursor, not the focus; crsrsh.cxx SwCursorShell::ShellLoseFocus only
 * hides it), and a word underlined already stays underlined while it is typed in, until it is right. Right-clicking an
 * underlined word puts up to 5 suggestions and "ignore" at the top of the context menu; a suggestion replaces the word
 * through the editor's own edit path (undo / save as any edit). "Ignore" holds for this session.
 */
import { onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener, useMutationObserver } from '@vueuse/core'
import { IconTextGrammarDismiss20Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { t } from '@/i18n'
import { spellCheckTexts, spellSuggest } from '@/webview-host/notebooksApi'
import { domOffset, domPosition, domText } from '@/features/notebooks/notebookDomText'
import { BLOCK_ROW, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, rowBlock, rowTextRoot } from './fastDocViewEditableParts'

interface SpellingError { start: number; length: number }

/** The highlight's name (styled in FastDocViewPage: `::highlight(fast-doc-view-spelling)`). */
export const SPELLING_HIGHLIGHT = 'fast-doc-view-spelling'
/** Checked texts kept (the mounted rows' paragraphs and some scrolled past): a bounded cache, never the document. */
const MAX_CACHED_TEXTS = 1000
const MAX_SUGGESTIONS = 5
const MAX_CACHED_SUGGESTIONS = 500
/** Core's SpellCheckLanguageNotSupportedException text: Windows has no dictionary for the language. */
const NO_DICTIONARY = 'no spell checking dictionary'

interface SharedHighlight { add(range: Range): unknown; delete(range: Range): boolean }
/** One highlight per window, shared by every editor drawn in it: each adds and removes only its own ranges. */
const windowHighlights = new WeakMap<object, SharedHighlight>()
/** How long the menu waits for suggestions not known yet; later ones go in one submenu row (the menu's height never changes). */
const SUGGESTIONS_WAIT_MS = 300

type Target = { block: number; start: number; length: number; word: string }
/** A letter or mark of a word (Hebrew points included): a replaced word's ends must not touch one. */
const WORD_CHAR = /[\p{L}\p{M}\p{N}'"\u05F3\u05F4]/u

/** Words ignored this session (every notebook, every window). */
const ignoredWords = new Set<string>()
/** Told when a word is ignored: every editor open takes its underlines off. */
const ignoredListeners = new Set<() => void>()

/** What is underlined in one drawn paragraph. */
interface Underlined { block: number; text: string; errors: SpellingError[]; ranges: Range[]; /** Where the underlined words start. */ starts: number[] }
type Caret = { block: number; at: number }

/** Where `starts` of `before` are in `after`, one change between them (LibreOffice wrong.cxx SwWrongList::Move). */
function movedStarts(starts: number[], before: string, after: string): Set<number> {
  const shorter = Math.min(before.length, after.length)
  let same = 0
  while (same < shorter && before[same] === after[same]) same++
  let tail = 0
  while (tail < shorter - same && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  return new Set(starts.flatMap((start) => (start <= same ? [start] : start >= before.length - tail ? [start + after.length - before.length] : [])))
}

export function useFastDocViewSpelling(options: {
  /** The editing host (the continuous view's scroller, or the Pages view's); null when not editing. */
  host: Ref<HTMLElement | null>
  /** Block `index`'s text root to replace a word in (the Pages view's copy holding the caret); undefined: the one drawn. */
  blockElement?: (index: number) => HTMLElement | null | undefined
  editor: {
    placeAt: (node: Node, offset: number) => { block: number; offset: number } | null
    replaceText: (block: number, offset: number, length: number, text: string) => void
  }
  /** The editor's splices of the block list (first..oldLast became first..newLast); returns the unsubscribe. */
  onSpliced: (listener: (first: number, oldLast: number, newLast: number) => void) => () => void
}) {
  const hostWindow = useHostWindow()
  const checked = new Map<string, SpellingError[]>()
  const suggestions = new Map<string, string[]>()
  /** The spelling items shown above the context menu's own (empty off a misspelled word). */
  const menuItems = shallowRef<ContextMenuItem[]>([])
  let disposed = false
  let checking = false
  let checkAgain = false
  /** A check comes, or runs: it ends with looking at `held`. */
  let isCheckDue = false
  /** The last check failed; the caret's next move asks once more. */
  let hasFailed = false, isAskedAgain = false
  /** Windows has no dictionary: this editor stops checking (logged once); a notebook opened later tries again (Core asks Windows again after a while). */
  let noDictionary = false
  /** The right-clicked word, moved with the editor's splices (null once its paragraph was replaced). */
  let target: Target | null = null
  onScopeDispose(options.onSpliced((first, oldLast, newLast) => {
    for (const one of drawn.values()) if (one.block > oldLast) one.block += newLast - oldLast
    if (held && held.block > oldLast) held.block += newLast - oldLast
    if (!target || target.block < first) return
    if (target.block > oldLast) target = { ...target, block: target.block + newLast - oldLast }
    else if (oldLast !== newLast || target.block !== first) target = null
  }))
  /** The mounted paragraphs' underlines (this editor's ranges in the window's shared highlight), by their drawing. */
  const drawn = new Map<HTMLElement, Underlined>()
  /** The rows (or what holds rows) whose drawing changed since they were last looked at. */
  const changed = new Set<Element>()
  /** The wrong word left without its underline because the caret is in it. */
  let held: { block: number; start: number; end: number } | null = null
  /** The right-click the menu items are for: suggestions arriving late for an older one are dropped. */
  let menuToken = 0

  function sharedHighlight(): SharedHighlight | null {
    const known = windowHighlights.get(hostWindow)
    if (known) return known
    const highlights = (hostWindow as unknown as { CSS?: { highlights?: Map<string, SharedHighlight> } }).CSS?.highlights
    const HighlightClass = (hostWindow as unknown as { Highlight?: new () => SharedHighlight }).Highlight
    if (!highlights || !HighlightClass) return null
    const highlight = highlights.get(SPELLING_HIGHLIGHT) ?? new HighlightClass()
    highlights.set(SPELLING_HIGHLIGHT, highlight)
    windowHighlights.set(hostWindow, highlight)
    return highlight
  }

  function setRanges(one: Underlined, ranges: Range[]): void {
    const highlight = sharedHighlight()
    for (const range of one.ranges) highlight?.delete(range)
    for (const range of ranges) highlight?.add(range)
    one.ranges = ranges
  }
  function takeAllOut(): void {
    for (const one of drawn.values()) setRanges(one, [])
    drawn.clear()
    changed.clear()
    held = null
  }

  /** The text roots of what changed that are still drawn (every copy: a block cut by a page edge is underlined on both pages). */
  function changedRoots(): Set<HTMLElement> {
    const roots = new Set<HTMLElement>()
    const host = options.host.value
    for (const element of changed) {
      if (!host?.contains(element)) continue
      const row = element.closest<HTMLElement>(BLOCK_ROW)
      for (const one of row ? [row] : element.querySelectorAll<HTMLElement>(BLOCK_ROW)) {
        const root = rowTextRoot(one)
        if (root) roots.add(root)
      }
    }
    changed.clear()
    return roots
  }

  function remember(text: string, errors: SpellingError[]): void {
    if (checked.size >= MAX_CACHED_TEXTS) checked.delete(checked.keys().next().value!)
    checked.set(text, errors)
  }

  /** Asks about the changed rows' texts not known yet (one call), then underlines those rows. */
  async function check(): Promise<void> {
    if (disposed || noDictionary) return
    if (checking) { checkAgain = true; return }
    checking = true
    try {
      do {
        checkAgain = false
        const roots = changedRoots()
        const missing = [...new Set([...roots].map(domText).filter((text) => text.trim() && !checked.has(text)))]
        if (missing.length > 0) {
          try {
            const results = await spellCheckTexts(missing)
            missing.forEach((text, index) => remember(text, results[index] ?? []))
            hasFailed = false
          } catch (error) {
            // asked again with the next change; before that once, at the next caret move
            for (const root of roots) if (root.isConnected) changed.add(root)
            isAskedAgain = !hasFailed
            hasFailed = true
            throw error
          }
        }
        if (!disposed && !noDictionary) draw(roots)
      } while (checkAgain && !disposed)
    } catch (error) {
      if (!stopIfNoDictionary(error)) console.error('[FastDocView] spell check failed', error)
    } finally {
      checking = isCheckDue = false
      letGoOfHeld()
    }
  }

  /** The caret in a paragraph's text; null with text selected, off the text, or at the paragraph's start. */
  function caretNow(): Caret | null {
    const selection = hostWindow.getSelection()
    const node = selection?.anchorNode
    if (!node || !selection.isCollapsed || !options.host.value?.contains(node)) return null
    const row = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>(BLOCK_ROW)
    const root = row && rowTextRoot(row)
    const at = root?.contains(node) ? domOffset(root, node, selection.anchorOffset) : 0
    return row && at > 0 ? { block: rowBlock(row), at } : null
  }

  /** Underlines the wrong words of `roots` from the answers here; a text not answered yet keeps what it has until its own check. */
  function draw(roots: Iterable<HTMLElement>): void {
    const caret = caretNow()
    for (const root of roots) {
      const row = root.closest<HTMLElement>(BLOCK_ROW)
      if (!row) continue
      const block = rowBlock(row), text = domText(root)
      const own = drawn.get(root)
      const errors = checked.get(text) ?? (own?.text === text ? own.errors : undefined)
      if (!errors) {
        // blank: nothing to ask; else changed while it was asked about: its own check follows
        if (own && !text.trim()) { setRanges(own, []); drawn.delete(root) }
        continue
      }
      const isCaretHere = caret?.block === block
      if (held?.block === block) held = null
      // underlined before the caret came: from this drawing, or the one it replaced
      const before = isCaretHere ? own ?? [...drawn.values()].find((one) => one.block === block) : undefined
      const stays = before && movedStarts(before.starts, before.text, text)
      const ranges: Range[] = [], starts: number[] = []
      for (const error of errors) {
        const end = error.start + error.length
        if (ignoredWords.has(text.slice(error.start, end))) continue
        if (isCaretHere && caret.at >= error.start && caret.at <= end && !stays?.has(error.start)) {
          held = { block, start: error.start, end }
          continue
        }
        const from = domPosition(root, error.start)
        const to = domPosition(root, end)
        if (!from || !to) continue
        const range = root.ownerDocument.createRange()
        range.setStart(from.node, from.offset)
        range.setEnd(to.node, to.offset)
        ranges.push(range)
        starts.push(error.start)
      }
      const one: Underlined = own ?? { block, text, errors, ranges: [], starts }
      setRanges(one, ranges)
      drawn.set(root, Object.assign(one, { block, text, errors, starts }))
    }
    for (const [root, one] of drawn) if (!options.host.value?.contains(root)) { setRanges(one, []); drawn.delete(root) }
  }

  // The caret out of the word left without its underline (an arrow, a click, a jump, a space): underlined now, nothing asked.
  function letGoOfHeld(): void {
    if (!held || disposed) return
    const caret = caretNow()
    if (caret?.block === held.block && caret.at >= held.start && caret.at <= held.end) return
    const { block } = held
    draw([...drawn].filter(([, one]) => one.block === block).map(([root]) => root))
  }
  // Texts a failed check left unanswered: asked once more (one failure is passing), then not before the text changes: LibreOffice, with
  // no speller that answers, takes the paragraph as checked until it changes (txtedt.cxx SwTextFrame::AutoSpell_: bSpell false,
  // SetWrongDirty(DONE); ndtxt.cxx sets TODO with the text's changes).
  useEventListener(hostWindow.document, 'selectionchange', () => {
    if (isCheckDue) return
    if (isAskedAgain) checkSoon()
    else letGoOfHeld()
  })
  const redrawAll = () => draw([...drawn.keys()])
  ignoredListeners.add(redrawAll)

  const checkAfterRest = useDebounceFn(() => { void check() }, 400)
  function checkSoon(): void {
    if (noDictionary) return
    isCheckDue = true
    isAskedAgain = false
    void checkAfterRest()
  }
  // typing, rows mounting / unmounting, a paragraph drawn again from the file
  useMutationObserver(options.host, (records) => {
    if (noDictionary) return      // (no check comes to let the rows go: each held its whole pages view)
    // a row gone is not asked about, and is not kept till the check under way is answered: it holds the whole view it was in
    if (records.some(({ removedNodes }) => removedNodes.length > 0)) for (const element of changed) if (!element.isConnected) changed.delete(element)
    for (const { type, target, addedNodes } of records) {
      const element = target.nodeType === Node.ELEMENT_NODE ? target as Element : target.parentElement
      const row = element?.closest(BLOCK_ROW)
      if (row) { if (row.isConnected) changed.add(row) }
      else if (type === 'childList') for (const node of addedNodes) if (node.nodeType === Node.ELEMENT_NODE && node.isConnected) changed.add(node as Element)
    }
    checkSoon()
  }, { childList: true, subtree: true, characterData: true })
  // the rows there already
  watch(options.host, (host) => { if (host && !noDictionary) { changed.add(host); checkSoon() } }, { immediate: true, flush: 'post' })
  onScopeDispose(() => {
    disposed = true
    ignoredListeners.delete(redrawAll)
    takeAllOut()
  })

  /** True for Core's "no dictionary" error: checking stops (logged once, full details). */
  function stopIfNoDictionary(error: unknown): boolean {
    if (!String((error as Error)?.message ?? error).includes(NO_DICTIONARY)) return false
    if (!noDictionary) console.error('[FastDocView] spell checking off: Windows has no Hebrew dictionary', error)
    noDictionary = true
    takeAllOut()
    return true
  }

  /** The misspelled word under the pointer: its paragraph block, offsets and text; null off one. */
  function wordAt(clientX: number, clientY: number): Target | null {
    const doc = hostWindow.document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
    let node: Node | null = null
    let offset = 0
    const position = doc.caretPositionFromPoint?.(clientX, clientY)
    if (position) { node = position.offsetNode; offset = position.offset }
    else {
      const range = doc.caretRangeFromPoint?.(clientX, clientY)
      if (range) { node = range.startContainer; offset = range.startOffset }
    }
    if (!node) return null
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
    const root = element?.closest<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    if (!root) return null
    const place = options.editor.placeAt(node, offset)
    if (!place) return null
    const text = domText(root)
    const at = domOffset(root, node, offset)
    const error = checked.get(text)?.find((e) => e.start <= at && at <= e.start + e.length)
    if (!error) return null
    const word = text.slice(error.start, error.start + error.length)
    if (ignoredWords.has(word)) return null
    return { block: place.block, start: error.start, length: error.length, word }
  }

  function rememberSuggestions(word: string, found: string[]): void {
    if (suggestions.size >= MAX_CACHED_SUGGESTIONS) suggestions.delete(suggestions.keys().next().value!)
    suggestions.set(word, found)
  }

  /** `word` stands alone at `start` of `text` (no letter or mark touching either end). */
  function isWholeWordAt(text: string, start: number, word: string): boolean {
    return text.startsWith(word, start)
      && !WORD_CHAR.test(text[start - 1] ?? ' ') && !WORD_CHAR.test(text[start + word.length] ?? ' ')
  }

  /**
   * The right-clicked word replaced by `suggestion`: its paragraph followed through the editor's splices (none: given up),
   * its text re-read now; moved within the paragraph (typing), the nearest whole-word occurrence; not found, nothing.
   */
  function replaceWord(suggestion: string): void {
    const current = target
    if (!current) return
    const chosen = options.blockElement?.(current.block)
    const root = chosen !== undefined ? chosen : options.host.value?.querySelector<HTMLElement>(`[data-index="${current.block}"] [${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    if (!root) return
    const text = domText(root)
    let start = -1
    if (isWholeWordAt(text, current.start, current.word)) start = current.start
    else {
      let best = Infinity
      for (let at = text.indexOf(current.word); at >= 0; at = text.indexOf(current.word, at + 1))
        if (isWholeWordAt(text, at, current.word) && Math.abs(at - current.start) < best) { best = Math.abs(at - current.start); start = at }
    }
    if (start < 0) return
    target = null
    options.editor.replaceText(current.block, start, current.length, suggestion)
  }

  const ignoreItems = (word: string): ContextMenuItem[] => [
    { label: t('notebooks.spelling.ignore'), icon: IconTextGrammarDismiss20Regular, action: () => { ignoredWords.add(word); for (const redraw of [...ignoredListeners]) redraw() } },
    { type: 'separator' },
  ]
  const suggestionItem = (suggestion: string) => ({ label: suggestion, action: () => replaceWord(suggestion) })

  /**
   * Before the context menu shows: its spelling items for the word under the pointer (none off a misspelled word).
   * Waits at most SUGGESTIONS_WAIT_MS for suggestions not known yet; later than that the menu shows with one "loading"
   * row, replaced IN PLACE by one submenu row of the suggestions - the menu's height and the rows below never move.
   */
  // Resolves false when a newer request took over meanwhile (its caller then shows nothing).
  async function prepareMenu(clientX: number, clientY: number): Promise<boolean> {
    const token = ++menuToken
    menuItems.value = []
    target = noDictionary ? null : wordAt(clientX, clientY)
    if (!target) return true
    const word = target.word
    let found = suggestions.get(word) ?? null
    if (!found) {
      const request = spellSuggest(word, MAX_SUGGESTIONS).then((result) => { rememberSuggestions(word, result); return result })
      found = await Promise.race([request.catch(() => null), new Promise<null>((resolve) => hostWindow.setTimeout(() => resolve(null), SUGGESTIONS_WAIT_MS))])
      if (token !== menuToken || disposed) return false
      if (!found) {
        menuItems.value = [{ type: 'heading', label: t('notebooks.spelling.loading') }, ...ignoreItems(word)]
        request
          .then((late) => {
            if (token !== menuToken || disposed) return
            const row: ContextMenuItem = late.length > 0
              ? { type: 'submenu', label: t('notebooks.spelling.suggestions'), items: late.map(suggestionItem) }
              : { type: 'heading', label: t('notebooks.spelling.noSuggestions') }
            menuItems.value = [row, ...ignoreItems(word)]
          })
          .catch((error: unknown) => {
            if (!stopIfNoDictionary(error)) console.error('[FastDocView] spelling suggestions failed', { word, error })
            if (token === menuToken && !disposed) menuItems.value = [{ type: 'heading', label: t('notebooks.spelling.noSuggestions') }, ...ignoreItems(word)]
          })
        return true
      }
    }
    menuItems.value = [
      ...(found.length > 0 ? found.map(suggestionItem) : [{ type: 'heading' as const, label: t('notebooks.spelling.noSuggestions') }]),
      ...ignoreItems(word),
    ]
    return true
  }

  return { menuItems, prepareMenu }
}
