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

  const highlights = (hostWindow as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
  const HighlightClass = (hostWindow as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight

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
    if (disposed) return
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
      console.error('[FastDocView] spell check failed', error)
    } finally {
      checking = false
    }
  }

  function draw(): void {
    if (!highlights || !HighlightClass || disposed) return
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
    highlights.set(SPELLING_HIGHLIGHT, new HighlightClass(...ranges))
  }

  const checkSoon = useDebounceFn(() => { void check() }, 400)
  useEventListener(options.host, 'input', checkSoon)
  // rows mounting / unmounting, a paragraph drawn again from the file
  useMutationObserver(options.host, checkSoon, { childList: true, subtree: true, characterData: true })
  onScopeDispose(() => {
    disposed = true
    highlights?.delete(SPELLING_HIGHLIGHT)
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

  /** Before the context menu shows: its spelling items for the word under the pointer (none off a misspelled word). */
  async function prepareMenu(clientX: number, clientY: number): Promise<void> {
    menuItems.value = []
    const target = wordAt(clientX, clientY)
    if (!target) return
    let found = suggestions.get(target.word)
    if (!found) {
      try {
        found = await spellSuggest(target.word, MAX_SUGGESTIONS)
        suggestions.set(target.word, found)
      } catch (error) {
        console.error('[FastDocView] spelling suggestions failed', error)
        found = []
      }
    }
    const items: ContextMenuItem[] = found.length > 0
      ? found.map((suggestion) => ({
          label: suggestion,
          action: () => options.editor.replaceText(target.block, target.start, target.length, suggestion),
        }))
      : [{ type: 'heading', label: t('notebooks.spelling.noSuggestions') }]
    items.push(
      { label: t('notebooks.spelling.ignore'), icon: IconTextGrammarDismiss20Regular, action: () => { ignoredWords.add(target.word); draw() } },
      { type: 'separator' },
    )
    menuItems.value = items
  }

  return { menuItems, prepareMenu }
}
