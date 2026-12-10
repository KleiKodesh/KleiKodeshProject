import { computed, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ftsSnippetTexts, getLinesByIndexes, getTocPathsForLines } from '@/webview-host/seforimApi'
import { plainTextOfRaw } from '@/features/full-text-search/fullTextSearchSnippets'
import { highlightSearchMatches, highlightSearchWords } from '@/utils/searchMatchHighlight'
import { SNIPPET_SHORT_CHARS, plainTextOfHtml, snippetFromMarkedHtml } from '@/utils/searchSnippet'
import type { SearchMatchIndex } from '@/utils/searchMatchIndex'
import type { ReaderSearchSnippet } from '@/components/sideBar/readerSideBarTypes'
import { logged } from '@/utils/errorLog'

/** Lines kept for result rows - the rows near the list's window, never the book. */
const CACHE_LINES = 400

interface LineInfo {
  content: string
  /** The line's TOC path ('' when no entry covers it). */
  place: string
  /** For a short line: its neighbour lines' plain text (the full-text search's short-snippet
   *  context, ftsSnippetTexts), so the row still fills its three lines. */
  context?: { before: string; after: string }
}

/**
 * The book view side bar's search tab, fed from the in-book search (useBookViewSearch): one row
 * per match (`matches.at(k)`: line + occurrence), its place the TOC path of the line (else
 * "Line n") and the text around the match. Only the rows the list draws ask for their line;
 * the lines come in one batch per frame and are kept in a small bounded cache.
 */
export function useBookViewSearchResults(options: {
  matches: Readonly<Ref<SearchMatchIndex>>
  /** The query the results are for (what the text is highlighted with). */
  resultsQuery: Readonly<Ref<string>>
  /** The words the query language matched (marked instead of the query, as the line renderer does); null for a substring search. */
  resultsWords: Readonly<Ref<readonly string[] | null>>
  bookId: () => number | undefined
  activeVersionId: () => number | null
  /** A line the book view's lines table already holds (same book and version), so it is not fetched again. */
  loadedLine: (lineIndex: number) => { id: number; lineIndex: number; content: string | null } | undefined
}) {
  const { t } = useI18n()
  const cache = new Map<number, LineInfo>()
  /** Each line's marked HTML for the current results' query / words: a line with N matches is marked once, not per row. */
  const markedCache = new Map<number, string>()
  const pending = new Set<number>()
  const requested = new Set<number>()
  /** Bumped when lines arrive: the list redraws its rows. */
  const version = ref(0)
  let generation = 0
  let flushScheduled = false

  function reset() {
    generation++
    cache.clear()
    pending.clear()
    requested.clear()
    markedCache.clear()
    version.value++
  }
  watch([options.bookId, options.activeVersionId], reset)
  // Other results: the marks are for another query / words.
  watch([options.resultsQuery, options.resultsWords], () => markedCache.clear())

  async function flush() {
    flushScheduled = false
    const bookId = options.bookId()
    const lineIndexes = [...pending]
    pending.clear()
    if (bookId == null || !lineIndexes.length) return
    const myGeneration = generation
    const versionId = options.activeVersionId() ?? 0
    try {
      // Lines the lines table already holds are taken from it; only the rest are fetched.
      const rows: { id: number; lineIndex: number; content: string }[] = []
      const missing: number[] = []
      for (const lineIndex of lineIndexes) {
        const loaded = options.loadedLine(lineIndex)
        if (loaded?.content != null) rows.push({ id: loaded.id, lineIndex: loaded.lineIndex, content: loaded.content })
        else missing.push(lineIndex)
      }
      if (missing.length) rows.push(...(await getLinesByIndexes(bookId, missing, versionId)))
      // Short lines (main text only: a version's line ids are not the library's) ask for their
      // neighbours, in the same batch as the full-text search page does.
      const shortIds = versionId ? [] : rows.filter((row) => plainTextOfRaw(row.content).length < SNIPPET_SHORT_CHARS).map((row) => row.id)
      const [paths, neighbours] = await Promise.all([
        getTocPathsForLines(rows.map((row) => row.id)).catch(logged('useBookViewSearchResults: getTocPathsForLines', new Map<number, string>())),
        shortIds.length ? ftsSnippetTexts([], shortIds).catch(logged('useBookViewSearchResults: ftsSnippetTexts', [])) : Promise.resolve([]),
      ])
      if (myGeneration !== generation) return
      // Tags and {X} markers stripped as the FTS page does (plainTextOfRaw), then entities (&nbsp;
      // ...) decoded: the FTS page renders HTML, this tab shows plain text.
      const contextById = new Map(neighbours.map((n) => [n.lineId, { before: plainTextOfHtml(plainTextOfRaw(n.before)), after: plainTextOfHtml(plainTextOfRaw(n.after)) }]))
      for (const row of rows) cache.set(row.lineIndex, { content: row.content, place: paths.get(row.id) ?? '', context: contextById.get(row.id) })
      // Bounded: the oldest lines go first (a Map keeps insertion order).
      for (const key of cache.keys()) {
        if (cache.size <= CACHE_LINES) break
        cache.delete(key)
        markedCache.delete(key)
        requested.delete(key)
      }
      version.value++
    } catch (err) {
      logged('useBookViewSearchResults: flush')(err)
      for (const lineIndex of lineIndexes) requested.delete(lineIndex)
    }
  }

  function lineOf(lineIndex: number): LineInfo | undefined {
    const info = cache.get(lineIndex)
    if (info || requested.has(lineIndex)) return info
    requested.add(lineIndex)
    pending.add(lineIndex)
    if (!flushScheduled) {
      flushScheduled = true
      queueMicrotask(() => void flush())
    }
    return undefined
  }

  const matchAt = (index: number) => options.matches.value.at(index)

  function keyOf(index: number): string {
    const match = matchAt(index)
    return match ? `${match.row}:${match.occurrence}` : ''
  }
  function locationOf(index: number): string {
    void version.value
    const match = matchAt(index)
    if (!match) return ''
    const info = lineOf(match.row)
    return info?.place || t('components.sideBar.line', { n: match.row + 1 })
  }
  function snippetOf(index: number): ReaderSearchSnippet | null {
    void version.value
    const match = matchAt(index)
    const info = match ? lineOf(match.row) : undefined
    if (!match || !info) return null
    let marked = markedCache.get(match.row)
    if (marked === undefined) {
      // Language mode marks the matched words (as the line renderer does), never the typed query.
      const words = options.resultsWords.value
      marked = words ? highlightSearchWords(info.content, words) : highlightSearchMatches(info.content, options.resultsQuery.value)
      markedCache.set(match.row, marked)
    }
    return snippetFromMarkedHtml(marked, match.occurrence, info.context)
      ?? { before: '', match: '', after: '' }
  }

  return { keyOf, locationOf, snippetOf, rowsVersion: computed(() => version.value) }
}
