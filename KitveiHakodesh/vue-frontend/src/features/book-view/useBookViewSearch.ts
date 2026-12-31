import { ref, shallowRef, computed, watch, onScopeDispose, readonly } from 'vue'
import { cancelLinesSubstringSearch, linesLanguageSearch, linesSubstringSearch } from '@/webview-host/seforimApi'
import { SearchMatchIndex } from '@/utils/searchMatchIndex'
import { logged } from '@/utils/errorLog'
import type { ReadQuery } from '@/composables/useReaderSearchOptions'
import { searchPhraseWords } from '@/utils/searchPhrase'

/**
 * In-book search: every place the typed words stand IN ORDER, next to each other, in the book's text
 * (part of a word is enough; diacritics, markup and the punctuation between words ignored), in reading order.
 * Some go to the library search's query language instead: a library search's own query, opened with its result and not
 * edited since (that search's rules, or the opened line might not match), text with operators, and text searched with the
 * bar's search options (useReaderSearchOptions).
 *
 * The service does the whole search (linesSubstringSearch): it narrows with the full-text
 * index when it can and confirms or scans the text natively, with the same normalization
 * the highlighter uses, and answers with the matching lines and their counts — numbers
 * only. No book text is ever held here for this.
 *
 * One ask per fresh query, for the whole book. Typing narrows: a query that
 * CONTAINS the previous one can only match lines the previous one matched, so only those
 * lines are searched again — and a whole-book answer still in flight when the query was
 * extended is waited for and narrowed from, not thrown away.
 */

/** The debounce after a keystroke: a single character matches most lines of any book, so it waits longer for the next one. */
const DEBOUNCE_MS = 150
const SINGLE_CHAR_DEBOUNCE_MS = 600

type Ranges = { bookId: number; firstLineIndex: number; lastLineIndex: number }[]

export function useBookViewSearch(options: {
  bookId: () => number | undefined
  /** The alternate version being shown, or null for the merged text. */
  activeVersionId: () => number | null
  /** The book's line count — how far a search reaches. */
  lineCount: () => number
  currentLineIndex: () => number
  /** How a text is searched (useReaderSearchOptions). */
  readQuery: (text: string) => ReadQuery
  /** Changes when the search options do: the query is searched again. */
  optionsVersion: () => number
}) {
  const query = ref('')
  // The query a search runs for, settled: a keystroke waits DEBOUNCE_MS for the next one,
  // a lone character SINGLE_CHAR_DEBOUNCE_MS (it is almost always the start of a word).
  const debouncedQuery = ref('')
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  watch(query, (value) => {
    if (debounceTimer) clearTimeout(debounceTimer)
    const delay = value.trim().length === 1 ? SINGLE_CHAR_DEBOUNCE_MS : DEBOUNCE_MS
    debounceTimer = setTimeout(() => { debounceTimer = null; debouncedQuery.value = value }, delay)
  })
  onScopeDispose(() => { if (debounceTimer) clearTimeout(debounceTimer) })

  const currentMatchIdx = ref(0)
  // The results as matching LINES plus a running count of occurrences - not an object per
  // occurrence. See SearchMatchIndex for why; do not go back to a list of matches.
  const matches = shallowRef<SearchMatchIndex>(SearchMatchIndex.EMPTY)

  function searchKey(bookId: number) {
    return `${bookId}:${options.activeVersionId() ?? 0}`
  }

  // ── Searching ────────────────────────────────────────────────────────────────

  // Token used to cancel an in-flight search when a new query arrives.
  let currentScanToken = 0

  /** The last complete search: its needle and the line indexes it matched (ascending). */
  let lastSearch: { key: string; needle: string; lineIndexes: number[] } | null = null

  /**
   * A whole-book answer still in flight when its query was extended: the next search
   * waits for it and narrows from it instead of searching the book again, so that request
   * is kept. Any other query (a different word, a shorter one, another book or version, the
   * bar closed) makes it stale: it is cancelled at the service (`searchId`), not left scanning.
   */
  let pendingWholeSearch: { key: string; needle: string; searchId: string; answer: Promise<{ lineIndexes: number[] } | null> } | null = null
  let nextSearchId = 0

  /** Stops the pending whole-book search at the service unless `keepFor` (key + needle) extends it. */
  function cancelStaleWholeSearch(keepFor?: { key: string; needle: string }) {
    const pending = pendingWholeSearch
    if (!pending) return
    if (keepFor && pending.key === keepFor.key && pending.needle.length >= 2 && keepFor.needle.includes(pending.needle)) return
    pendingWholeSearch = null
    void cancelLinesSubstringSearch(pending.searchId).catch(logged('useBookViewSearch: cancelLinesSubstringSearch'))
  }
  onScopeDispose(() => cancelStaleWholeSearch())

  /** The previous search's matched lines, when the new needle can only match among them. */
  async function narrowingFor(key: string, needle: string): Promise<number[] | null> {
    const previous = lastSearch
    if (previous && previous.key === key && previous.needle.length >= 2 && needle.includes(previous.needle)) return previous.lineIndexes
    const pending = pendingWholeSearch
    if (!pending || pending.key !== key || pending.needle.length < 2 || !needle.includes(pending.needle)) return null
    const answer = await pending.answer
    return answer ? answer.lineIndexes : null
  }

  /** Ascending line indexes as (first, last) runs — the ranges a search of listed lines takes. */
  function runsOf(bookId: number, lineIndexes: number[]): Ranges {
    const ranges: Ranges = []
    for (const index of lineIndexes) {
      const last = ranges[ranges.length - 1]
      if (last && last.lastLineIndex === index - 1) last.lastLineIndex = index
      else ranges.push({ bookId, firstLineIndex: index, lastLineIndex: index })
    }
    return ranges
  }

  /** The results of an answer (lines and their counts). */
  function matchesOf(lineIndexes: number[], counts: number[]): SearchMatchIndex {
    return SearchMatchIndex.fromRowCounts(lineIndexes, counts)
  }

  /**
   * The query the current results are FOR - what the text is highlighted with, together with
   * the result lines (`matches.has`). Set with the results, so the marks never show one
   * word over another word's lines, and never change while the reader is still typing.
   */
  const resultsQuery = ref('')
  /** The words the query language matched (the text is marked with these, never the typed text); null for a substring search. */
  const resultsWords = shallowRef<readonly string[] | null>(null)

  function publish(found: SearchMatchIndex, forQuery: string, words: readonly string[] | null = null) {
    resultsWords.value = words
    resultsQuery.value = forQuery
    matches.value = found
    // Anchor the current match to the nearest line at or after the current position.
    const nearest = found.firstAtOrAfter(options.currentLineIndex())
    currentMatchIdx.value = nearest >= found.total ? 0 : nearest
  }

  async function runScan(scanQuery: string) {
    const token = ++currentScanToken
    const isStale = () => token !== currentScanToken
    // The words as they are matched: a query whose words contain the previous one's can be narrowed from it.
    const needle = searchPhraseWords(scanQuery).join(' ')
    const bookId = options.bookId()
    const total = options.lineCount()

    if (!needle || bookId == null || !total) {
      cancelStaleWholeSearch()
      matches.value = SearchMatchIndex.EMPTY
      resultsQuery.value = ''
      resultsWords.value = null
      currentMatchIdx.value = 0
      return
    }
    const key = searchKey(bookId)
    const versionId = options.activeVersionId() ?? 0
    cancelStaleWholeSearch({ key, needle })

    // The library search's query language over the whole book (the service answers the lines,
    // their matched-word counts and the matched words).
    const { text: sentText, language } = options.readQuery(scanQuery)
    if (language) {
      const answer = await linesLanguageSearch(sentText, [{ bookId, firstLineIndex: 0, lastLineIndex: total - 1 }], versionId, language)
        .catch(logged('useBookViewSearch: linesLanguageSearch', null))
      if (isStale() || !answer) return
      if (answer.language) {
        lastSearch = null   // a language answer is never narrowed from (its words are not substrings)
        publish(matchesOf(answer.lineIndexes, answer.counts), scanQuery, answer.words)
        return
      }
      // The service found no language to read: the substring search below answers it.
    }

    const narrowing = await narrowingFor(key, needle)
    if (isStale()) return
    if (narrowing) {
      const answer = narrowing.length
        ? await linesSubstringSearch(scanQuery, runsOf(bookId, narrowing), versionId).catch(logged('useBookViewSearch: runsOf', null))
        : { lineIndexes: [], counts: [] }
      if (isStale() || !answer) return
      lastSearch = { key, needle, lineIndexes: answer.lineIndexes }
      publish(matchesOf(answer.lineIndexes, answer.counts), scanQuery)
      return
    }

    // The whole book, in one request: the service answers it from the index in tens of
    // milliseconds, so a first request for the lines around the reader only cost a second
    // round trip.
    const searchId = `book-${bookId}-${++nextSearchId}`
    // A cancelled answer (the search went stale) is no answer: never narrowed from, never shown.
    const answer = linesSubstringSearch(scanQuery, [{ bookId, firstLineIndex: 0, lastLineIndex: total - 1 }], versionId, searchId)
      .then((found) => (found.cancelled ? null : found))
      .catch(logged('useBookViewSearch: linesSubstringSearch', null))
    const pending = { key, needle, searchId, answer }
    pendingWholeSearch = pending
    const whole = await answer
    if (pendingWholeSearch === pending) pendingWholeSearch = null
    if (isStale() || !whole) return
    lastSearch = { key, needle, lineIndexes: whole.lineIndexes }
    publish(matchesOf(whole.lineIndexes, whole.counts), scanQuery)
  }

  // Search whenever the debounced query changes, and again when the shown version
  // changes (a different text).
  watch(debouncedQuery, (newQuery) => { void runScan(newQuery) })
  watch(options.optionsVersion, () => { if (debouncedQuery.value) void runScan(debouncedQuery.value) })
  watch(options.activeVersionId, () => {
    lastSearch = null
    cancelStaleWholeSearch()
    if (debouncedQuery.value) void runScan(debouncedQuery.value)
  })
  // Another book: no result of the last one stays; the query runs once its lines are known (below).
  watch(options.bookId, () => {
    lastSearch = null
    cancelStaleWholeSearch()
    currentScanToken++
    matches.value = SearchMatchIndex.EMPTY
    currentMatchIdx.value = 0
  })
  // A query set before the book's lines were known (a library search's hit opened here) runs once they are.
  watch(options.lineCount, (count, previous) => { if (count && !previous && debouncedQuery.value.trim()) void runScan(debouncedQuery.value) })

  const matchCount = computed(() => matches.value.total)
  const currentMatch = computed(() => matches.value.at(currentMatchIdx.value))
  const currentMatchLineIndex = computed(() => currentMatch.value?.row ?? -1)
  const currentMatchOccurrence = computed(() => currentMatch.value?.occurrence ?? 0)

  /**
   * Re-anchor the current match to wherever the reader is now, in the direction
   * they asked to travel: 'forward' takes the first match at or after the top of
   * the view, 'backward' the last match above it. Each wraps at the end.
   *
   * Direction matters because this runs after the reader has scrolled away, and
   * an undirected "nearest" would send Shift+Enter forwards — the opposite of the
   * key they pressed.
   */
  function gotoNearestMatch(direction: 'forward' | 'backward' = 'forward') {
    const found = matches.value
    if (!found.total) return
    const cursor = options.currentLineIndex()
    if (direction === 'backward') {
      // Last match strictly above the view; wrap to the final match.
      const before = found.lastBefore(cursor)
      currentMatchIdx.value = before < 0 ? found.total - 1 : before
      return
    }
    const nearest = found.firstAtOrAfter(cursor)
    currentMatchIdx.value = nearest >= found.total ? 0 : nearest
  }

  function next() {
    if (matchCount.value) currentMatchIdx.value = (currentMatchIdx.value + 1) % matchCount.value
  }
  function prev() {
    if (matchCount.value)
      currentMatchIdx.value = (currentMatchIdx.value - 1 + matchCount.value) % matchCount.value
  }
  function clear() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
    debouncedQuery.value = ''
    resultsQuery.value = ''   // the highlights go with the closed bar, at once
    resultsWords.value = null
    query.value = ''
    currentScanToken++ // cancel any in-flight search
    lastSearch = null
    cancelStaleWholeSearch()
    matches.value = SearchMatchIndex.EMPTY
    currentMatchIdx.value = 0
  }

  return {
    query,
    /**
     * What the text is HIGHLIGHTED with: the query of the current results, on the result
     * lines only (`matches.has`). Not the raw `query`: every change of that re-rendered
     * the rows in the window, 50-100 ms per keystroke, delaying the next keystroke and the
     * search behind it.
     */
    highlightQuery: readonly(resultsQuery),
    /** The words to mark instead of `highlightQuery` when the query language answered (null: mark the query's phrase). */
    highlightWords: computed(() => resultsWords.value),
    /** The results: the lines the text is highlighted on (`has`), and the match navigation. */
    // A computed, not readonly(): readonly would wrap the typed arrays in a deep proxy.
    matches: computed(() => matches.value),
    matchCount,
    currentMatchIdx,
    currentMatchLineIndex,
    currentMatchOccurrence,
    next,
    prev,
    clear,
    gotoNearestMatch,
  }
}
