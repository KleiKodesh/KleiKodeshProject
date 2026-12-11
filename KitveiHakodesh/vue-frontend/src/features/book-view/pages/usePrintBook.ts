// Prints a book as pages from any view (lines or pages): the shared page source (useBookPagesSource) feeds a dedicated,
// bare paginator (printPagedDocument). The reader's view is never switched. The Print row opens the print dialog
// (BookViewPrintDialog): the reader picks paper, margins, text size and layout, then sees the pages being prepared until the
// browser's print dialog opens. Print pages carry the text only - no word-link markers, notes or the reader's highlights.
import { computed, ref } from 'vue'
import { useSettingsStore, type PagesNumberPlace, type PagesTextLayout } from '@/stores/settingsStore'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { PrintCancelled, printPagedDocument, type PrintProgress } from '@/components/pagedView/printPagedDocument'
import { cleanTextFlagsFor } from '@/utils/hebrewTextProcessing'
import { useBookViewStore } from '@/stores/bookViewStore'
import { logged } from '@/utils/errorLog'
import { useBookViewLineRenderer } from '../lines/useBookViewLineRenderer'
import type { LinesTable } from '../lines/linesTable'
import { useBookPagesSource, type BookPagesOverrides } from './useBookPagesSource'
import { PAGE_MARGIN_TWIPS } from './pagesTextLayout'

export interface PrintBookInput {
  tabId: string
  bookId: number
  lines: () => LinesTable
  lineCharacterCounts: () => Uint16Array | Int32Array | null
  activeVersionId: () => number | null
  bookIsCommentary: () => boolean
  bookHasTeamim: () => boolean
  headingLines: () => readonly number[] | null
  getAltTocPaths?: (lineIndex: number) => string[]
  ensureTocAtLine?: (lineIndex: number) => Promise<unknown>
}

/** The papers a book can be printed on (twips; 1 in = 1440). */
export const PRINT_PAPERS = {
  a4: { widthTwips: 11906, heightTwips: 16838 },
  letter: { widthTwips: 12240, heightTwips: 15840 },
  a5: { widthTwips: 8392, heightTwips: 11906 },
} as const
export type PrintPaper = keyof typeof PRINT_PAPERS

/** Extra room on the binding edge (twips), mirrored on facing pages: the browser's print dialog has no binding option. */
export const PRINT_BINDINGS = { none: 0, small: 360, medium: 720, large: 1080 } as const
export type PrintBinding = keyof typeof PRINT_BINDINGS

export interface PrintOptions {
  binding: PrintBinding
  paper: PrintPaper
  /** Where the page number goes (the Pages view's choice to start with). */
  numberPlace: PagesNumberPlace
  /** The text's size against the reader's own (percent). */
  textSizePercent: number
  /** The Pages view's text layout, margins included (the dialog starts from the reader's own). */
  layout: PagesTextLayout
}

/** What the dialog shows: choosing, preparing (with progress), or nothing. */
export type PrintStage = 'closed' | 'options' | 'preparing'

/** Call in setup (the page source injects the word-link targets there). */
export function usePrintBook(input: PrintBookInput) {
  const settingsStore = useSettingsStore()
  const bookViewStore = useBookViewStore()
  const hostWindow = useHostWindow()

  const stage = ref<PrintStage>('closed')
  const progress = ref<PrintProgress | null>(null)
  const options = ref<PrintOptions>({ paper: 'a4', binding: 'none', textSizePercent: 100, numberPlace: settingsStore.pagesNumberPlace, layout: { ...settingsStore.pagesTextLayout } })
  /** Set only while a print runs: the pages are laid out with these instead of the Pages view's own choices. */
  const active = ref<PrintOptions | null>(null)
  let abort: AbortController | null = null
  /** True from the Start click until the preview has closed (the dialog is gone earlier): no second print meanwhile. */
  let running = false

  const cleanFlags = () => cleanTextFlagsFor(bookViewStore.getCleanOptions(input.tabId, input.bookId), input.bookIsCommentary())
  const { lineContent, forgetLines } = useBookViewLineRenderer(settingsStore, computed(cleanFlags), () => ({ activeVersionId: input.activeVersionId() }))
  const overrides = (): BookPagesOverrides | null => {
    const chosen = active.value
    if (!chosen) return null
    const paper = PRINT_PAPERS[chosen.paper]
    return {
      textLayout: chosen.layout,
      fontPx: (bookViewStore.getBookFont(input.tabId, input.bookId).fontSize / 100) * 15 * chosen.textSizePercent / 100,
      page: { ...paper, marginTwips: PAGE_MARGIN_TWIPS[chosen.layout.margins] ?? PAGE_MARGIN_TWIPS.normal, bindingTwips: PRINT_BINDINGS[chosen.binding] },
    }
  }
  const pages = useBookPagesSource({
    tabId: input.tabId,
    bookId: input.bookId,
    overrides,
    lines: input.lines,
    lineCharacterCounts: input.lineCharacterCounts,
    activeVersionId: input.activeVersionId,
    bookHasTeamim: input.bookHasTeamim,
    headingLines: input.headingLines,
    getAltTocPaths: input.getAltTocPaths,
    ensureTocAtLine: input.ensureTocAtLine,
    searchQuery: () => '',
    cleanTextFlags: cleanFlags,
    lineContent,
    hostDocument: () => hostWindow.document,
    forgetLines,
  })

  /** The Print row: the dialog opens with the reader's own text layout, margins and page number place as the starting point. */
  function openDialog() {
    if (running || stage.value === 'preparing') return
    options.value = { ...options.value, numberPlace: settingsStore.pagesNumberPlace, layout: { ...settingsStore.pagesTextLayout } }
    stage.value = 'options'
  }

  function cancel() {
    if (stage.value === 'preparing') abort?.abort()
    else stage.value = 'closed'
  }

  async function start() {
    if (running || stage.value !== 'options') return
    running = true
    stage.value = 'preparing'
    progress.value = { phase: 'layout', percent: NaN }
    abort = new AbortController()
    active.value = { ...options.value, layout: { ...options.value.layout } }
    try {
      await printPagedDocument({
        hostWindow,
        openSource: pages.openSource,
        decorate: pages.pageDecorator.value,
        levelColumnEnds: pages.textLayout.value.twoColumns,
        layoutStore: pages.layoutStore.value,
        scopeAttributes: { ...pages.pageScope.value, 'data-pages-number-place': active.value.numberPlace },
        // the page number in Hebrew numerals, as the Pages view writes it
        markerNumberFormat: 'hebrew1',
        pageWidthPx: PRINT_PAPERS[active.value.paper].widthTwips / 15,
        signal: abort.signal,
        onProgress: next => {
          progress.value = next
          // the browser's print dialog is up: this dialog has done its part
          if (next.phase === 'dialog') stage.value = 'closed'
        },
      })
    } catch (caught) {
      if (!(caught instanceof PrintCancelled)) logged('print book')(caught)
    } finally {
      running = false
      active.value = null
      abort = null
      progress.value = null
      stage.value = 'closed'
    }
  }

  return { stage, progress, options, openDialog, start, cancel }
}
