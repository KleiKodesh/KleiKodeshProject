/**
 * Spell checking in editing mode (notebooks): Windows' own checker through the service (Core SpellCheck - the
 * browser's checker has no Hebrew). Only the MOUNTED rows are checked and underlined (WINDOWED): each row's paragraph
 * text is checked once per text (debounced after typing, rows mounting or redrawn), and its misspelled words are drawn
 * with the CSS Custom Highlight API (no DOM change, so the editor's text reading is untouched). Right-clicking an
 * underlined word puts up to 5 suggestions and "ignore" at the top of the context menu; a suggestion replaces the word
 * through the editor's own edit path (undo / save as any edit). "Ignore" holds for this session.
 */
import { onScopeDispose, shallowRef, type Ref } from 'vue'
import { useDebounceFn, useEventListener, useMutationObserver } from '@vueuse/core'
import { IconTextGrammarDismiss20Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { t } from '@/i18n'
import { spellCheckTexts, spellSuggest } from '@/webview-host/notebooksApi'
import { domOffset, domPosition, domText } from '@/features/notebooks/notebookDomText'
import { BLOCK_ROW, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, rowTextRoot } from './fastDocViewEditableParts'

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

export function useFastDocViewSpelling(options: {
  /** The editing host (the continuous view's scroller, or the Pages view's); null when not editing. */
  host: Ref<HTMLElement | null>
  /** Block `index`'s text root to replace a word in (the Pages view's copy holding the caret); undefined: the one drawn. */
  blockElement?: (index: number) => HTMLElement | null | undefined
  editor: {
    placeAt: (node: Node, offset: number) => { block: number; offset: number } | null
    replaceText: (from: { block: number; offset: number; isInFile: false }, length: number, text: string) => void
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
  /** Windows has no dictionary: this editor stops checking (logged once); a notebook opened later tries again (Core asks Windows again after a while). */
  let noDictionary = false
  /** The right-clicked word, moved with the editor's splices (null once its paragraph was replaced). */
  let target: Target | null = null
  onScopeDispose(options.onSpliced((first, oldLast, newLast) => {
    if (!target || target.block < first) return
    if (target.block > oldLast) target = { ...target, block: target.block + newLast - oldLast }
    else if (oldLast !== newLast || target.block !== first) target = null
  }))
  /** This editor's ranges in the window's shared highlight. */
  let ownRanges: Range[] = []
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

  function setOwnRanges(ranges: Range[]): void {
    const highlight = sharedHighlight()
    if (!highlight) return
    for (const range of ownRanges) highlight.delete(range)
    for (const range of ranges) highlight.add(range)
    ownRanges = ranges
  }

  function mountedRoots(): { root: HTMLElement; text: string }[] {
    // every drawn copy: a block cut by a page edge is underlined on both pages
    const rows = options.host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []
    const roots: { root: HTMLElement; text: string }[] = []
    for (const row of rows) {
      const root = rowTextRoot(row)
      if (root) roots.push({ root, text: domText(root) })
    }
    return roots
  }

  function remember(text: string, errors: SpellingError[]): void {
    if (checked.size >= MAX_CACHED_TEXTS) checked.delete(checked.keys().next().value!)
    checked.set(text, errors)
  }

  /** Checks the mounted rows' texts not checked yet (one call), then draws the underlines. */
  async function check(): Promise<void> {
    if (disposed || noDictionary) return
    if (checking) { checkAgain = true; return }
    checking = true
    try {
      do {
        checkAgain = false
        const missing = [...new Set(mountedRoots().map((r) => r.text).filter((text) => text.trim() && !checked.has(text)))]
        if (missing.length > 0) {
          const results = await spellCheckTexts(missing)
          missing.forEach((text, index) => remember(text, results[index] ?? []))
        }
        draw()
      } while (checkAgain && !disposed)
    } catch (error) {
      if (!stopIfNoDictionary(error)) console.error('[FastDocView] spell check failed', error)
    } finally {
      checking = false
    }
  }

  function draw(): void {
    if (disposed) return
    const ranges: Range[] = []
    for (const { root, text } of mountedRoots()) {
      for (const error of checked.get(text) ?? []) {
        if (ignoredWords.has(text.slice(error.start, error.start + error.length))) continue
        const start = domPosition(root, error.start)
        const end = domPosition(root, error.start + error.length)
        if (!start || !end) continue
        const range = root.ownerDocument.createRange()
        range.setStart(start.node, start.offset)
        range.setEnd(end.node, end.offset)
        ranges.push(range)
      }
    }
    setOwnRanges(ranges)
  }

  const checkSoon = useDebounceFn(() => { void check() }, 400)
  useEventListener(options.host, 'input', checkSoon)
  // rows mounting / unmounting, a paragraph drawn again from the file
  useMutationObserver(options.host, checkSoon, { childList: true, subtree: true, characterData: true })
  onScopeDispose(() => {
    disposed = true
    setOwnRanges([])
  })

  /** True for Core's "no dictionary" error: checking stops (logged once, full details). */
  function stopIfNoDictionary(error: unknown): boolean {
    if (!String((error as Error)?.message ?? error).includes(NO_DICTIONARY)) return false
    if (!noDictionary) console.error('[FastDocView] spell checking off: Windows has no Hebrew dictionary', error)
    noDictionary = true
    setOwnRanges([])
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
    options.editor.replaceText({ block: current.block, offset: start, isInFile: false }, current.length, suggestion)
  }

  const ignoreItems = (word: string): ContextMenuItem[] => [
    { label: t('notebooks.spelling.ignore'), icon: IconTextGrammarDismiss20Regular, action: () => { ignoredWords.add(word); draw() } },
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
