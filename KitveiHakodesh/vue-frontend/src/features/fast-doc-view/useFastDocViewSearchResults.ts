import { computed, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FastDocViewApi } from '@/webview-host/fastDocViewApi'
import type { SearchMatchIndex } from '@/utils/searchMatchIndex'
import { SNIPPET_SHORT_CHARS, plainTextOfHtml, snippetFromMarkedHtml } from '@/utils/searchSnippet'
import type { ReaderSearchSnippet } from '@/components/sideBar/readerSideBarTypes'
import { highlightFastDocViewSearchMatches } from './fastDocViewSearchHighlight'
import type { FastDocViewOutlineNode } from './fastDocViewOutline'

/** Blocks kept for result rows - those near the list's window, never the document. */
const CACHE_BLOCKS = 400

/**
 * FastDocView's side bar search tab, fed from its in-document search (useFastDocViewSearch):
 * one row per match (`matches.at(k)`: block + occurrence), its place the heading the block
 * is under (else "Paragraph n") and the text around the match, cut where the page marks it.
 * Only the rows the list draws ask for their block, fetched in runs and kept in a small bounded
 * cache of its own (the reader's block cache is left to the reader's window).
 */
export function useFastDocViewSearchResults(options: {
  api: FastDocViewApi
  documentId: () => string | null | undefined
  matches: Readonly<Ref<SearchMatchIndex>>
  /** The query the shown results belong to (the search's resultsQuery). */
  query: () => string
  /** The words a query language matched (marked instead of the query), or null for a plain search. */
  words?: () => readonly string[] | null
  /** A block's HTML when the reader's own block cache already holds it (no fetch then); undefined when not cached. */
  blockAt?: (index: number) => string | undefined
  outline: () => readonly FastDocViewOutlineNode[]
  /** The page's clean-text step, as its blocks are drawn. */
  clean: (html: string) => string
}) {
  const { t } = useI18n()
  const cache = new Map<number, string>()
  const pending = new Set<number>()
  const requested = new Set<number>()
  const version = ref(0)
  /** Per block: its marked HTML for the last (html, query, words) it was marked with - a redraw of the list marks nothing again. */
  const marked = new Map<number, { html: string; query: string; words: readonly string[] | null; marked: string }>()
  let generation = 0
  let flushScheduled = false

  watch(options.documentId, () => {
    generation++
    cache.clear()
    pending.clear()
    requested.clear()
    marked.clear()
    version.value++
  })

  async function flush() {
    flushScheduled = false
    const documentId = options.documentId()
    const blocks = [...pending].sort((a, b) => a - b)
    pending.clear()
    if (!documentId || !blocks.length) return
    const myGeneration = generation
    // runs of adjacent blocks, one call each
    const runs: [number, number][] = []
    for (const block of blocks) {
      const last = runs[runs.length - 1]
      if (last && last[0] + last[1] === block) last[1]++
      else runs.push([block, 1])
    }
    try {
      const fetched = (await Promise.all(runs.map(([first, count]) => options.api.blocks(documentId, first, count)))).flatMap((reply) => reply.blocks)
      if (myGeneration !== generation) return
      for (const block of fetched) cache.set(block.index, block.html)
      // A block that did not come back (past the end) is empty, so a row waiting on it as
      // context does not wait forever.
      for (const block of blocks) if (!cache.has(block)) cache.set(block, '')
      for (const key of cache.keys()) {
        if (cache.size <= CACHE_BLOCKS) break
        cache.delete(key)
        requested.delete(key)
      }
      version.value++
    } catch (caught) {
      console.error('useFastDocViewSearchResults: block fetch failed', caught)
      for (const block of blocks) requested.delete(block)
    }
  }

  function htmlOf(block: number): string | undefined {
    // the reader's cache first: only blocks it does not hold are fetched (in runs, one call each)
    const shown = options.blockAt?.(block)
    if (shown !== undefined) return shown
    const html = cache.get(block)
    if (html !== undefined || requested.has(block)) return html
    requested.add(block)
    pending.add(block)
    if (!flushScheduled) {
      flushScheduled = true
      queueMicrotask(() => void flush())
    }
    return undefined
  }

  /** The last heading at or before `block` (headings are in block order). */
  function headingOf(block: number): string {
    const nodes = options.outline()
    let low = 0
    let high = nodes.length - 1
    let found = ''
    while (low <= high) {
      const middle = (low + high) >> 1
      if (nodes[middle]!.blockIndex <= block) { found = nodes[middle]!.text; low = middle + 1 } else high = middle - 1
    }
    return found
  }

  const matchAt = (index: number) => options.matches.value.at(index)

  function keyOf(index: number): string {
    const match = matchAt(index)
    return match ? `${match.row}:${match.occurrence}` : ''
  }
  function locationOf(index: number): string {
    const match = matchAt(index)
    if (!match) return ''
    return headingOf(match.row) || t('components.sideBar.paragraph', { n: match.row + 1 })
  }
  function snippetOf(index: number): ReaderSearchSnippet | null {
    void version.value
    const match = matchAt(index)
    const html = match ? htmlOf(match.row) : undefined
    if (!match || html === undefined) return null
    const cleaned = options.clean(html)
    // A short block takes its neighbour blocks' text as context (the full-text search page's
    // short-snippet rule), so the row still fills its three lines.
    let context: { before: string; after: string } | undefined
    if (plainTextOfHtml(cleaned).length < SNIPPET_SHORT_CHARS) {
      const previous = match.row > 0 ? htmlOf(match.row - 1) : ''
      const next = htmlOf(match.row + 1)
      if (previous === undefined || next === undefined) return null
      context = { before: previous ? plainTextOfHtml(options.clean(previous)) : '', after: next ? plainTextOfHtml(options.clean(next)) : '' }
    }
    return snippetFromMarkedHtml(markedHtmlOf(match.row, cleaned), match.occurrence, context)
      ?? { before: '', match: '', after: '' }
  }

  /** The block's HTML with the search marks - a query language's matched words, else the query - cached per block. */
  function markedHtmlOf(block: number, html: string): string {
    const query = options.query()
    const words = options.words?.() ?? null
    const known = marked.get(block)
    if (known && known.html === html && known.query === query && known.words === words) return known.marked
    const result = highlightFastDocViewSearchMatches(html, query, words, { phrase: true })
    marked.delete(block)
    marked.set(block, { html, query, words, marked: result })
    for (const key of marked.keys()) {
      if (marked.size <= CACHE_BLOCKS) break
      marked.delete(key)
    }
    return result
  }

  return { keyOf, locationOf, snippetOf, rowsVersion: computed(() => version.value) }
}
