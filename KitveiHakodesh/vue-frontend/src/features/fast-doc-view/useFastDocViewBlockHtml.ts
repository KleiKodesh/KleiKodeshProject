import { useSettingsStore } from '@/stores/settingsStore'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { markReadAloudWord, type ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import { fastDocViewDisplayHtml } from './fastDocViewDisplayHtml'
import { highlightFastDocViewSearchMatches } from './fastDocViewSearchHighlight'
import type { useFastDocViewPictures } from './useFastDocViewPictures'

/** The search marks a block shows: the shown results' query (empty: none) and, for a language search, its words. */
export type FastDocViewBlockSearchMarks = { query: string; words: readonly string[] | null }

export type FastDocViewBlockHtmlOptions = {
  blockAt: (index: number) => { html?: string | null } | undefined
  pictures: Pick<ReturnType<typeof useFastDocViewPictures>, 'sourcesFor' | 'withPictureSources'>
  searchMarksFor?: (index: number) => FastDocViewBlockSearchMarks
  readAloudWordFor?: (index: number) => ReadAloudWordMark | null
  /** Editable blocks: the parts the library draws (fields, note marks, list labels, pictures...) get contenteditable="false". */
  editable?: () => boolean
}

/**
 * The parts of a block's HTML that are drawn, not typed: field results, note marks, list labels, tab fills,
 * pictures, shapes, charts, math, form controls, breaks. In an editable block the caret never enters them.
 */
const FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR = [
  '[data-field]', '[class^="field-"]', '[class*=" field-"]',
  '.note-reference', '.note-mark', '.footnote-marker', '.list-marker', '.te-label', '.tab', '.toc-leader',
  'img', 'svg', '.word-picture', '.word-shape', '.word-chart', '.word-art', '[data-fontwork]', '[data-autogrow]',
  '.omath', '.odf-formula', '.form-checkbox', '.image-placeholder', '.unsupported',
  '.page-break', '.column-break', '.section-break',
].join(',')

const EMPTY_SEARCH_MARKS: FastDocViewBlockSearchMarks = { query: '', words: null }

/** What a block's shown HTML was made from, and the HTML: rebuilt only when one of them changed. */
type ShownBlockHtml = {
  cleanTextFlags: unknown; censorKey: unknown; query: string; words: readonly string[] | null
  word: unknown; pictureSources: unknown; editable: boolean; html: string
}

/**
 * A FastDocView block's HTML as it is drawn (FastDocViewBlock): clean text and divine names, the search
 * marks, the word read aloud, the picture sources and, for an editable block, the drawn-only parts locked.
 */
export function useFastDocViewBlockHtml(options: FastDocViewBlockHtmlOptions) {
  const settingsStore = useSettingsStore()
  const hostWindow = useHostWindow()
  // Keyed by the block object itself: a new copy of the block (a fetch) makes its entry go with the old one.
  const shownBlockHtml = new WeakMap<object, ShownBlockHtml>()

  function withDrawnPartsLocked(html: string): string {
    const template = hostWindow.document.createElement('template')
    template.innerHTML = html
    for (const element of template.content.querySelectorAll(FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR)) element.setAttribute('contenteditable', 'false')
    return template.innerHTML
  }

  function blockHtml(index: number): string {
    const block = options.blockAt(index)
    if (!block) return ''
    // Every reactive input is read on each call (so the row still follows them); the work runs only when one changed -
    // the row's v-html and its directives then see the very same HTML.
    const cleanTextFlags = settingsStore.cleanTextFlags
    const censorKey = settingsStore.censorCacheKey
    const { query, words } = options.searchMarksFor?.(index) ?? EMPTY_SEARCH_MARKS
    const word = options.readAloudWordFor?.(index) ?? null
    const pictureSources = options.pictures.sourcesFor(block.html ?? '')
    const editable = options.editable?.() ?? false
    const shown = shownBlockHtml.get(block)
    if (shown && shown.cleanTextFlags === cleanTextFlags && shown.censorKey === censorKey && shown.query === query && shown.words === words &&
        shown.word === word && shown.pictureSources === pictureSources && shown.editable === editable) return shown.html
    // The book view's clean-text (Ctrl+D, global setting) first, then the search marks, as its line renderer;
    // the picture sources last (never searched or cleaned).
    const html = fastDocViewDisplayHtml(block.html ?? '')
    const marked = query ? highlightFastDocViewSearchMatches(html, query, words) : html
    // The word being read aloud, as the book view marks it in its line.
    const spoken = word ? markReadAloudWord(marked, word) : marked
    const pictured = options.pictures.withPictureSources(spoken)
    const result = editable ? withDrawnPartsLocked(pictured) : pictured
    shownBlockHtml.set(block, { cleanTextFlags, censorKey, query, words, word, pictureSources, editable, html: result })
    return result
  }

  return { blockHtml }
}
