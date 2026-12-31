import { ref, shallowRef, computed, watch, onScopeDispose, readonly } from 'vue'
import { commentarySearch } from '@/webview-host/seforimApi'
import type { CommentaryPanelListArgs } from '@/webview-host/queries.types'
import { TYPED_SEARCH_LANGUAGE } from '@/utils/searchLanguage'
import type { ReadQuery } from '@/composables/useReaderSearchOptions'
import { searchPhraseWords } from '@/utils/searchPhrase'
import { SearchMatchIndex } from '@/utils/searchMatchIndex'
import type { CommentaryGroup } from './useCommentary'
import { logged } from '@/utils/errorLog'

/**
 * The commentary panel's search: every place the typed words stand in order, next to each other (part of a word is enough), in the
 * panel's lines (diacritics and markup ignored), in panel order.
 *
 * Core does the whole search (commentarySearch) over the held list's lines: it reads the list's
 * runs of lines in SQL, searches them (full-text index when it can, native scan otherwise) and
 * answers the matching ROWS and their counts - numbers only. The page holds no line ids for it.
 *
 * Typing narrows: a query that CONTAINS the previous one can only match rows the previous one
 * matched, so only those rows are searched again.
 */

/** The debounce after a keystroke: a single character matches most lines of any book, so it waits longer for the next one. */
const DEBOUNCE_MS = 150
const SINGLE_CHAR_DEBOUNCE_MS = 600

export function useCommentarySearch(
  groups: () => CommentaryGroup[],
  /** How a text is searched, and what changes when the search options do (useReaderSearchOptions). */
  options: { readQuery: (text: string) => ReadQuery; version: () => number },
  currentFlatIndex: () => number = () => 0,
  /** What the held list was loaded for (null: no list): the search runs over that list in Core. */
  listArgs: () => CommentaryPanelListArgs | null = () => null,
) {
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
  // The results as matching panel ROWS plus a running count of occurrences - not an object per
  // occurrence. See SearchMatchIndex for why; do not go back to a list of matches.
  const matches = shallowRef<SearchMatchIndex>(SearchMatchIndex.EMPTY)
  /** The query the current results are FOR - what the panel is highlighted with, on the result rows only. */
  const resultsQuery = ref('')
  /** The words the query language matched (the panel marks these, never the typed text); null for a plain search. */
  const resultsWords = shallowRef<readonly string[] | null>(null)

  let currentSearchToken = 0

  /** The last complete search on these groups: its needle and the flat indexes it matched. */
  let lastSearch: { needle: string; flatIndexes: number[] } | null = null

  /**
   * A full-panel answer still in flight when its query was extended: the next search waits
   * for it and narrows from it instead of searching the panel again. The request itself is
   * never cancelled — its answer is what the extended query needs.
   */
  let pendingSearch: { needle: string; answer: Promise<number[] | null> } | null = null

  /** The previous search's matched lines, when the new needle can only match among them. */
  async function narrowingFor(needle: string): Promise<number[] | null> {
    const previous = lastSearch
    if (previous && previous.needle.length >= 2 && needle.includes(previous.needle)) return previous.flatIndexes
    const pending = pendingSearch
    if (!pending || pending.needle.length < 2 || !needle.includes(pending.needle)) return null
    return pending.answer
  }

  async function runSearch(searchQuery: string) {
    const token = ++currentSearchToken
    const isStale = () => token !== currentSearchToken
    const needle = searchPhraseWords(searchQuery).join(' ')
    const args = listArgs()
    if (!needle || !args || !groups().length) {
      matches.value = SearchMatchIndex.EMPTY
      resultsQuery.value = ''
      resultsWords.value = null
      currentMatchIdx.value = 0
      return
    }
    const read = options.readQuery(searchQuery)
    const language = !!read.language
    const narrowing = language ? null : await narrowingFor(needle)
    if (isStale()) return
    if (narrowing && !narrowing.length) { lastSearch = { needle, flatIndexes: [] }; publish(SearchMatchIndex.EMPTY, searchQuery); return }
    const request = commentarySearch(args, read.text, {
      language,
      ...(read.language ?? TYPED_SEARCH_LANGUAGE),
      withinRows: narrowing,
    }).catch(logged('useCommentarySearch: commentarySearch', null))
    const pending = { needle, answer: request.then((answer) => (answer && !answer.language ? answer.rows : null)) }
    if (!language) pendingSearch = pending
    const answer = await request
    if (pendingSearch === pending) pendingSearch = null
    if (isStale() || !answer) return
    if (answer.language) {
      lastSearch = null
      pendingSearch = null
      publish(SearchMatchIndex.fromRowCounts(answer.rows, answer.counts), searchQuery, answer.words)
      return
    }
    lastSearch = { needle, flatIndexes: answer.rows }
    publish(SearchMatchIndex.fromRowCounts(answer.rows, answer.counts), searchQuery)
  }

  function publish(found: SearchMatchIndex, forQuery: string, words: readonly string[] | null = null) {
    resultsWords.value = words
    resultsQuery.value = forQuery
    matches.value = found
    const nearest = found.firstAtOrAfter(currentFlatIndex())
    currentMatchIdx.value = nearest >= found.total ? 0 : nearest
  }

  watch(debouncedQuery, (searchQuery) => { void runSearch(searchQuery) })
  watch(options.version, () => { if (debouncedQuery.value) void runSearch(debouncedQuery.value) })
  // The panel shows other lines (a new base line, a filter change): new lines to search.
  // Keyed by the list itself (each installed list is a new array), not by its shape.
  watch(
    () => groups(),
    () => {
      lastSearch = null
      pendingSearch = null
      if (debouncedQuery.value) void runSearch(debouncedQuery.value)
      else { matches.value = SearchMatchIndex.EMPTY; resultsQuery.value = ''; resultsWords.value = null }
    },
  )

  const matchCount = computed(() => matches.value.total)
  const currentMatch = computed(() => matches.value.at(currentMatchIdx.value))
  const currentMatchFlatIndex = computed(() => currentMatch.value?.row ?? -1)
  const currentMatchOccurrence = computed(() => currentMatch.value?.occurrence ?? 0)

  /**
   * Re-anchor to wherever the reader has scrolled this panel, in the direction
   * they asked to travel. Mirrors the book text's gotoNearestMatch.
   */
  function gotoNearestMatch(direction: 'forward' | 'backward' = 'forward') {
    const found = matches.value
    if (!found.total) return
    const cur = currentFlatIndex()
    if (direction === 'backward') {
      const before = found.lastBefore(cur)
      currentMatchIdx.value = before < 0 ? found.total - 1 : before
      return
    }
    const nearest = found.firstAtOrAfter(cur)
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
    currentSearchToken++
    lastSearch = null
    pendingSearch = null
    matches.value = SearchMatchIndex.EMPTY
    currentMatchIdx.value = 0
  }

  return {
    query,
    /**
     * What the panel is HIGHLIGHTED with: the query of the current results, on their rows only
     * (`matches.has`). Not the raw `query`: every change of that re-rendered the rows in the
     * window, 50-100 ms per keystroke, delaying the next keystroke and the search behind it.
     */
    highlightQuery: readonly(resultsQuery),
    /** The words to mark instead of `highlightQuery` when the query language answered (null: the query's phrase). */
    highlightWords: computed(() => resultsWords.value),
    /** The results: the rows the panel is highlighted on (`has`), and the match navigation. A computed, not readonly(): readonly would deep-proxy the typed arrays. */
    matches: computed(() => matches.value),
    matchCount,
    currentMatchIdx,
    currentMatchFlatIndex,
    currentMatchOccurrence,
    next,
    prev,
    clear,
    gotoNearestMatch,
  }
}
