import { ref, watch } from 'vue'
import { useFastDocViewSearch } from '@/features/fast-doc-view/useFastDocViewSearch'
import type { FastDocViewApi, FastDocViewSearchLanguage } from '@/webview-host/fastDocViewApi'
import { documentSearchLanguage } from '@/utils/searchLanguage'
import { searchPhrasePattern, searchPhraseWords } from '@/utils/searchPhrase'
import { logged } from '@/utils/errorLog'
import { pdfDocumentSearchApi } from './pdfDocumentSearch'
import type { PdfScroller } from './usePdfScroller'

/** The fork's find controller API for matches found elsewhere (pdf_find_controller.js "Matches found by another search"). */
export interface PdfMatchMarks {
  showMatches(params: { query: string | string[]; pages: Iterable<number>; entireWord?: boolean }): void
  addMatchPages(pages: Iterable<number>): void
  ensurePageMatches(pageIndex: number): Promise<boolean>
  selectMatch(pageIndex: number, occurrence: number): Promise<void>
  clearMatches(): void
  /** Finds the query in one page's text; pdf.js calls it per page, and it may be replaced. */
  match(query: string | string[], pageContent: string, pageIndex: number): { index: number; length: number }[] | undefined
  readonly pageMatches: number[][]
  readonly pageMatchesLength: number[][]
}

export interface PdfDocumentSearchOptions {
  /** The PDF's file on disk (the service reads it); null: no search (nothing to read). */
  filePath: () => string | null
  /** The folder search's options when this text is the query it opened the PDF with, unedited; else null. */
  openedSearchLanguage: (text: string) => FastDocViewSearchLanguage | null
}

/**
 * The PDF reader's in-document search: FastDocView's search (useFastDocViewSearch - steps, count, Enter / Shift+Enter,
 * re-anchoring after a scroll, typing never moves the view) over the service's PDF search (pdfDocumentSearch.ts: PDFium,
 * its index beside the app). pdf.js reads no text for it: the find controller only marks the matched words on the pages
 * it draws, and shows a match when the reader steps to it.
 */
export function usePdfDocumentSearch(pdf: PdfScroller, options: PdfDocumentSearchOptions) {
  const marks = pdf.findController as unknown as PdfMatchMarks
  const search = useFastDocViewSearch({
    // only search / searchNotes are called (useFastDocViewSearch); the rest of FastDocView's API is not a PDF's
    api: pdfDocumentSearchApi as FastDocViewApi,
    documentId: options.filePath,
    currentBlock: () => Math.max(0, pdf.pageNumber.value - 1),
    language: (text) => documentSearchLanguage(text, options.openedSearchLanguage(text)),
    phrase: true,
    // the service's page cap per step (PdfDocumentSearch.MaxPagesPerStep)
    blocksPerStep: 500,
  })

  /** The words of a plain search of several, marked as the service matched them: in order, next to each other, one mark per match. */
  let markedPhrase: RegExp | null = null
  /** The typed text as the service matched it: one word alone loses the punctuation typed after it ("word -"). */
  const plainQueryOf = (text: string) => {
    const words = searchPhraseWords(text)
    return words.length === 1 ? words[0]! : text.trim()
  }
  const matchQuery = marks.match.bind(marks)
  marks.match = (query, pageContent, pageIndex) => markedPhrase
    ? Array.from(pageContent.matchAll(markedPhrase), (found) => ({ index: found.index, length: found[0].length }))
    : matchQuery(query, pageContent, pageIndex)

  /** Bumped whenever the controller is given a new search to mark (its found matches start over). */
  const marksGeneration = ref(0)
  /** Pages already handed to the controller for the search shown. */
  let shownPages = new Set<number>()
  /** What the controller marks now (the typed text, or a language search's words so far). */
  let shownKey = ''

  watch(
    [search.matches, search.markWords, search.isLanguageSearch, () => search.resultsQuery.value],
    ([matches, words, isLanguage]) => {
      if (matches.total === 0) {
        if (shownKey) marks.clearMatches()
        shownKey = ''
        shownPages = new Set()
        return
      }
      // A language search marks the words it matched (a step may add some); a plain one the typed text.
      // the query the shown results belong to, never the text still being typed
      const query: string | string[] = isLanguage ? [...words] : plainQueryOf(search.resultsQuery.value)
      const key = JSON.stringify(query)
      const rows = Array.from(matches.rows)
      if (key !== shownKey) {
        shownKey = key
        shownPages = new Set(rows)
        markedPhrase = typeof query === 'string' ? searchPhrasePattern(query) : null
        marks.showMatches({ query, pages: rows, entireWord: isLanguage })
        marksGeneration.value++
        return
      }
      const added = rows.filter((row) => !shownPages.has(row))
      for (const row of added) shownPages.add(row)
      if (added.length) marks.addMatchPages(added)
    },
  )

  /** The page a step showed: the view moving there is the step's own scroll, not the reader's. */
  let shownMatchPage = -1

  /** Shows the current match (after a step or a result row picked). */
  function show(match: { block: number; occurrence: number } | undefined) {
    if (!match) return
    pdf.jumpHistory.pushCurrentPosition()
    shownMatchPage = match.block
    void marks.selectMatch(match.block, match.occurrence).catch(logged('usePdfDocumentSearch: selectMatch'))
  }

  function step(direction: 'forward' | 'backward') {
    show(search.step(direction))
  }

  function select(index: number) {
    show(search.select(index))
  }

  function clear() {
    search.query.value = ''
    search.clear()
    marks.clearMatches()
    shownKey = ''
    shownPages = new Set()
  }

  // Pages moved / deleted before a save: the service's pages (the file's) are no longer the reader's - the search ends.
  pdf.eventBus.on('pagesedited', (e: { type?: string }) => {
    if (e.type !== 'copy' && e.type !== 'cancelCopy') clear()
  })

  // The reader scrolled (not a step's own jump): the next step re-anchors to the view (as in the book view).
  watch(pdf.pageNumber, (page) => {
    if (page - 1 === shownMatchPage) return
    shownMatchPage = -1
    search.onReaderScroll()
  })

  return {
    query: search.query,
    matches: search.matches,
    matchCount: search.matchCount,
    currentMatch: search.currentMatch,
    isSearching: search.isSearching,
    marks,
    marksGeneration,
    step,
    select,
    clear,
  }
}

export type PdfDocumentSearch = ReturnType<typeof usePdfDocumentSearch>
