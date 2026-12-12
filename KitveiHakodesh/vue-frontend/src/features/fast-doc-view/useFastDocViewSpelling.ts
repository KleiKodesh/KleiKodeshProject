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
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE } from './fastDocViewEditableParts'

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
/** Set when Windows has no dictionary: checking stops for the session (logged once). */
let noDictionary = false

/** Words ignored this session (every notebook, every window). */
const ignoredWords = new Set<string>()

export function useFastDocViewSpelling(options: {
  /** The editing host (the scroller's viewport); null when not editing. */
  host: Ref<HTMLElement | null>
  editor: {
    placeAt: (node: Node, offset: number) => { block: number; offset: number } | null
    replaceText: (block: number, offset: number, length: number, text: string) => void
  }
}) {
  const hostWindow = useHostWindow()
  const checked = new Map<string, SpellingError[]>()
  const suggestions = new Map<string, string[]>()
  /** The spelling items shown above the context menu's own (empty off a misspelled word). */
  const menuItems = shallowRef<ContextMenuItem[]>([])
  let disposed = false
  let checking = false
  let checkAgain = false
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
    const rows = options.host.value?.querySelectorAll<HTMLElement>('[data-index]') ?? []
    const roots: { root: HTMLElement; text: string }[] = []
    for (const row of rows) {
      const root = row.querySelector<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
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
      if (String((error as Error)?.message ?? error).includes(NO_DICTIONARY)) {
        if (!noDictionary) console.error('[FastDocView] spell checking off: Windows has no Hebrew dictionary', error)
        noDictionary = true
      } else console.error('[FastDocView] spell check failed', error)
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

  /** The misspelled word under the pointer: its paragraph block, offsets and text; null off one. */
  function wordAt(clientX: number, clientY: number): { block: number; start: number; length: number; word: string } | null {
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

  /** The word replaced by `suggestion`, when its paragraph still holds it (re-read now: typing may have moved it); else nothing. */
  function replaceWord(target: { block: number; start: number; length: number; word: string }, suggestion: string): void {
    const root = options.host.value?.querySelector<HTMLElement>(`[data-index="${target.block}"] [${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    if (!root) return
    const text = domText(root)
    let start = target.start
    if (text.slice(start, start + target.length) !== target.word) {
      // moved within its paragraph: the nearest occurrence
      const before = text.lastIndexOf(target.word, start)
      const after = text.indexOf(target.word, start)
      start = before < 0 ? after : after < 0 ? before : start - before <= after - start ? before : after
      if (start < 0) return
    }
    options.editor.replaceText(target.block, start, target.length, suggestion)
  }

  function itemsFor(target: { block: number; start: number; length: number; word: string }, found: string[] | null): ContextMenuItem[] {
    const items: ContextMenuItem[] = found === null ? []
      : found.length > 0 ? found.map((suggestion) => ({ label: suggestion, action: () => replaceWord(target, suggestion) }))
      : [{ type: 'heading', label: t('notebooks.spelling.noSuggestions') }]
    items.push(
      { label: t('notebooks.spelling.ignore'), icon: IconTextGrammarDismiss20Regular, action: () => { ignoredWords.add(target.word); draw() } },
      { type: 'separator' },
    )
    return items
  }

  /**
   * Before the context menu shows (synchronous: the menu never waits): its spelling items for the word under the pointer
   * (none off a misspelled word). Suggestions not known yet are added when the service answers, while the menu is open.
   */
  function prepareMenu(clientX: number, clientY: number): void {
    const token = ++menuToken
    menuItems.value = []
    const target = wordAt(clientX, clientY)
    if (!target) return
    const known = suggestions.get(target.word)
    menuItems.value = itemsFor(target, known ?? null)
    if (known) return
    spellSuggest(target.word, MAX_SUGGESTIONS)
      .then((found) => {
        rememberSuggestions(target.word, found)
        if (token === menuToken && !disposed) menuItems.value = itemsFor(target, found)
      })
      .catch((error: unknown) => console.error('[FastDocView] spelling suggestions failed', { word: target.word, error }))
  }

  return { menuItems, prepareMenu }
}
