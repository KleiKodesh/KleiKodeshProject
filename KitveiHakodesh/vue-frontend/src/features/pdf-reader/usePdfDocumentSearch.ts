import { ref, watch } from 'vue'
import { searchKeyOf, useFastDocViewSearch } from '@/features/fast-doc-view/useFastDocViewSearch'
import type { FastDocViewApi } from '@/webview-host/fastDocViewApi'
import type { ReaderSearchOptions } from '@/composables/useReaderSearchOptions'
import { findPhraseInPdfText, searchPhraseWords } from '@/utils/searchPhrase'
import { logged } from '@/utils/errorLog'
import { pdfDocumentSearchApi, type PdfMatchedWord } from './pdfDocumentSearch'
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
  /** The bar's search options, and the rules of the folder search that opened the PDF. */
  searchOptions: ReaderSearchOptions
}

/** A page's words and their letters, split and compared exactly as the service does (Core PdfDocumentSearch PageWord / LettersOf). */
const PAGE_WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}"'\u05F3\u05F4\u2018-\u201F]*[\p{L}\p{N}\p{M}])?/gu
const lettersOf = (word: string) => word.normalize('NFKD').replace(/[^\p{L}\p{Nd}]/gu, '').toLowerCase()

/**
 * The PDF reader's in-document search: FastDocView's search (useFastDocViewSearch - steps, count, Enter / Shift+Enter,
 * re-anchoring after a scroll, typing never moves the view) over the service's PDF search (pdfDocumentSearch.ts: PDFium,
 * its index beside the app). pdf.js reads no text for it: the find controller only marks the matched words on the pages
 * it draws, and shows a match when the reader steps to it.
 */
export function usePdfDocumentSearch(pdf: PdfScroller, options: PdfDocumentSearchOptions) {
  const marks = pdf.findController as unknown as PdfMatchMarks
  /** A query-language search's matches by search (searchKeyOf) and page, as the service found them (the shown query's, and a newer one's running). */
  const matchesOf = new Map<string, Map<number, PdfMatchedWord[][]>>()
  /** Per page of the search shown: each match's first mark (a match of several words has a mark per word). */
  const firstMarks = new Map<number, number[]>()
  const search = useFastDocViewSearch({
    // only search / searchNotes are called (useFastDocViewSearch); the rest of FastDocView's API is not a PDF's
    api: {
      ...pdfDocumentSearchApi,
      async search(...args: Parameters<FastDocViewApi['search']>) {
        const step = await pdfDocumentSearchApi.search(...args)
        if (step.language) {
          const key = searchKeyOf(args[1], args[5])
          let pages = matchesOf.get(key)
          if (!pages) matchesOf.set(key, (pages = new Map()))
          step.hitBlocks.forEach((page, i) => pages.set(page, step.hitMatches[i] ?? []))
        }
        return step
      },
    } as unknown as FastDocViewApi,
    documentId: options.filePath,
    currentBlock: () => Math.max(0, pdf.pageNumber.value - 1),
    language: (text) => options.searchOptions.read(text).language,
    sentText: (text) => options.searchOptions.read(text).text,
    optionsVersion: () => options.searchOptions.version.value,
    phrase: true,
    // the service's page cap per step (PdfDocumentSearch.MaxPagesPerStep)
    blocksPerStep: 500,
  })

  /** The plain search shown (null: a language search). Several words are marked as the service matched them: in order, next to each other, one mark per match. */
  let markedPhrase: string | null = null
  /** The typed text as the service matched it: one word alone loses the punctuation typed after it ("word -"). */
  const plainQueryOf = (text: string) => {
    const words = searchPhraseWords(text)
    return words.length === 1 ? words[0]! : text.trim()
  }
  const matchQuery = marks.match.bind(marks)
  marks.match = (query, pageContent, pageIndex) => {
    const phrase = markedPhrase === null ? null : findPhraseInPdfText(markedPhrase, pageContent, search.matches.value.countOf(pageIndex))
    if (phrase) return phrase
    const matches = matchesOf.get(search.resultsKey.value)?.get(pageIndex)
    return Array.isArray(query) && matches ? markMatches(matches, pageContent, pageIndex) : matchQuery(query, pageContent, pageIndex)
  }

  /** A mark on every word of the page's matches, and on no other: the same word standing alone is not a result. */
  function markMatches(matches: PdfMatchedWord[][], pageContent: string, pageIndex: number) {
    const places = new Map<string, { index: number; length: number }[]>()
    for (const word of pageContent.matchAll(PAGE_WORD)) {
      const letters = lettersOf(word[0])
      const place = { index: word.index, length: word[0].length }
      const same = places.get(letters)
      if (same) same.push(place)
      else places.set(letters, [place])
    }
    const marked = new Map<number, number>()
    const starts = matches.map((words) => {
      let start = Infinity
      for (const { letters, occurrence } of words) {
        const place = places.get(letters)?.[occurrence]
        if (!place) continue
        marked.set(place.index, place.length)
        start = Math.min(start, place.index)
      }
      return start
    })
    const inOrder = [...marked].sort((a, b) => a[0] - b[0]).map(([index, length]) => ({ index, length }))
    firstMarks.set(pageIndex, starts.map((start) => Math.max(0, inOrder.findIndex((mark) => mark.index === start))))
    return inOrder
  }

  /** The mark a page's match starts with (once the page's marks are found: ensurePageMatches). */
  function markOf(pageIndex: number, occurrence: number): number {
    return firstMarks.get(pageIndex)?.[occurrence] ?? occurrence
  }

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
        firstMarks.clear()
        return
      }
      // A language search marks the words it matched (a step may add some); a plain one the typed text.
      // the query the shown results belong to, never the text still being typed
      const query: string | string[] = isLanguage ? [...words] : plainQueryOf(search.resultsQuery.value)
      // (a language search's marks are its matches, not its words alone: the same words in another query are another search)
      const key = JSON.stringify([query, isLanguage ? search.resultsKey.value : ''])
      const rows = Array.from(matches.rows)
      if (key !== shownKey) {
        shownKey = key
        shownPages = new Set(rows)
        firstMarks.clear()
        const typedKey = search.keyOfQuery(search.query.value)
        for (const kept of matchesOf.keys()) if (kept !== search.resultsKey.value && kept !== typedKey) matchesOf.delete(kept)
        markedPhrase = typeof query === 'string' ? query : null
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
    // the page's marks first: they say which mark the match starts with
    void marks.ensurePageMatches(match.block)
      .then(() => { if (shownMatchPage === match.block) return marks.selectMatch(match.block, markOf(match.block, match.occurrence)) })
      .catch(logged('usePdfDocumentSearch: selectMatch'))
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
    matchesOf.clear()
    firstMarks.clear()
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
    markOf,
    marksGeneration,
    step,
    select,
    clear,
  }
}

export type PdfDocumentSearch = ReturnType<typeof usePdfDocumentSearch>
