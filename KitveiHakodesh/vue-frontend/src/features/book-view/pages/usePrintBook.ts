// Prints a book as pages from any view (lines or pages): the shared page source (useBookPagesSource) feeds a dedicated,
// bare paginator (printPagedDocument). The reader's view is never switched. Print pages carry the text only - no
// word-link markers, notes or the reader's highlights.
import { computed, ref } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { printPagedDocument } from '@/components/pagedView/printPagedDocument'
import { cleanTextFlagsFor } from '@/utils/hebrewTextProcessing'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useBookViewLineRenderer } from '../lines/useBookViewLineRenderer'
import type { LinesTable } from '../lines/linesTable'
import { useBookPagesSource } from './useBookPagesSource'

export interface PrintBookInput {
  tabId: string
  bookId: number
  lines: () => LinesTable
  lineCharacterCounts: () => Uint16Array | Int32Array | null
  activeVersionId: () => number | null
  bookIsCommentary: () => boolean
  bookHasTeamim: () => boolean
  headingLines: () => readonly number[] | null
}

/** Call in setup (the page source injects the word-link targets there). */
export function usePrintBook(input: PrintBookInput) {
  const settingsStore = useSettingsStore()
  const bookViewStore = useBookViewStore()
  const hostWindow = useHostWindow()
  /** 0-100 while the pages are laid out for printing, null when idle. */
  const printPercent = ref<number | null>(null)
  let running = false

  const cleanFlags = () => cleanTextFlagsFor(bookViewStore.getCleanOptions(input.tabId, input.bookId), input.bookIsCommentary())
  const { lineContent, forgetLines } = useBookViewLineRenderer(settingsStore, computed(cleanFlags), () => ({ activeVersionId: input.activeVersionId() }))
  const pages = useBookPagesSource({
    bookId: input.bookId,
    lines: input.lines,
    lineCharacterCounts: input.lineCharacterCounts,
    activeVersionId: input.activeVersionId,
    bookHasTeamim: input.bookHasTeamim,
    headingLines: input.headingLines,
    searchQuery: () => '',
    cleanTextFlags: cleanFlags,
    lineContent,
    hostDocument: () => hostWindow.document,
    forgetLines,
  })

  async function printBook() {
    console.info('[print] clicked; running =', running, 'headingLines =', input.headingLines() == null ? 'null (TOC not loaded)' : 'ready', 'lines =', input.lines().length)
    if (running) return
    running = true
    try {
      await printPagedDocument({
        hostWindow,
        openSource: pages.openSource,
        decorate: pages.pageDecorator.value,
        levelColumnEnds: pages.textLayout.value.twoColumns,
        layoutStore: pages.layoutStore.value,
        scopeAttributes: pages.pageScope.value,
        onProgress: percent => { printPercent.value = percent },
      })
      console.info('[print] done')
    } catch (caught) {
      console.error('[print] failed', caught)
      throw caught
    } finally {
      running = false
      printPercent.value = null
    }
  }

  return { printBook, printPercent }
}
