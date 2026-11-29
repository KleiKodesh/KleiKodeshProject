import { computed, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ftsSnippetTexts, getLinesByBookIndexes, getLinesPaged, getTocPathsForLines } from '@/webview-host/seforimApi'
import { plainTextOfRaw } from '@/features/full-text-search/fullTextSearchSnippets'
import { highlightSearchMatches } from '@/utils/searchMatchHighlight'
import { SNIPPET_SHORT_CHARS, plainTextOfHtml, snippetFromMarkedHtml } from '@/utils/searchSnippet'
import type { SearchMatchIndex } from '@/utils/searchMatchIndex'
import type { ReaderSearchSnippet } from '@/components/sideBar/readerSideBarTypes'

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
  bookId: () => number | undefined
  activeVersionId: () => number | null
}) {
  const { t } = useI18n()
  const cache = new Map<number, LineInfo>()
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
    version.value++
  }
  watch([options.bookId, options.activeVersionId], reset)

  async function flush() {
    flushScheduled = false
    const bookId = options.bookId()
    const lineIndexes = [...pending]
    pending.clear()
    if (bookId == null || !lineIndexes.length) return
    const myGeneration = generation
    const versionId = options.activeVersionId() ?? 0
    try {
      const rows = versionId
        ? (await Promise.all(lineIndexes.map((lineIndex) => getLinesPaged(bookId, 1, lineIndex, versionId)))).flat()
        : await getLinesByBookIndexes(lineIndexes.map((lineIndex) => ({ bookId, lineIndex })))
      // Short lines (main text only: a version's line ids are not the library's) ask for their
      // neighbours, in the same batch as the full-text search page does.
      const shortIds = versionId ? [] : rows.filter((row) => plainTextOfRaw(row.content).length < SNIPPET_SHORT_CHARS).map((row) => row.id)
      const [paths, neighbours] = await Promise.all([
        getTocPathsForLines(rows.map((row) => row.id)).catch(() => new Map<number, string>()),
        shortIds.length ? ftsSnippetTexts([], shortIds).catch(() => []) : Promise.resolve([]),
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
        requested.delete(key)
      }
      version.value++
    } catch {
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
    return snippetFromMarkedHtml(highlightSearchMatches(info.content, options.resultsQuery.value), match.occurrence, info.context)
      ?? { before: '', match: '', after: '' }
  }

  return { keyOf, locationOf, snippetOf, rowsVersion: computed(() => version.value) }
}
