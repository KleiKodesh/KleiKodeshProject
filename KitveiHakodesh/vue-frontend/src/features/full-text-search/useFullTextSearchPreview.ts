/**
 * Windowed live preview ("הצג עוד") for full-text-search results.
 *
 * Toggling a result swaps its clamped snippet for a fixed-height scrollable
 * window over the book, seeded around the matched line. Scrolling toward
 * either edge lazily loads a chunk of lines in that direction and trims the
 * opposite edge past MAX_LINES — the whole book is reachable but the loaded
 * window stays capped no matter how far the user scrolls.
 *
 * Highlighting reuses the book view's highlightFromSnippet — the same
 * diacritic/entity-aware walk that marks the snippet's matched terms anywhere
 * in the loaded lines.
 */
import { reactive } from 'vue'
import { getPreviewWindow, type PreviewWindow } from '@/webview-host/seforimApi'
import { appendUnmarkedNotesMarker } from '@/features/book-view/lines/lineNotes'
import type { LineNote } from '@/webview-host/queries.types'
import type { WordLinkAnchor } from '@/webview-host/queries.types'
import { highlightFromSnippet, withSearchLandingPoint } from '@/features/book-view/lines/useBookViewLineRenderer'
import { applyWordLinkAnchors } from '@/features/book-view/lines/wordLinkAnchors'
import { standsAsBlock } from '@/features/book-view/lines/lineStandsAsBlock'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { hitPlaceOf, type HitPlace } from './hitPlace'
import { sourceLineOf } from './noteIds'
import { snippetHtmlOf } from './fullTextSearchSnippets'

export interface PreviewLine {
  id: number
  lineIndex: number
  html: string
  /** Inline notes (line_note) of the line - previewed by hovering their markers. */
  notes: LineNote[]
  /** Stands as a block of its own in paragraph mode (decided once, when the line is built). */
  block: boolean
}

export interface PreviewState {
  loading: boolean
  /** Matched line's 0-based index within its book (-1 when it is not in the line table). */
  lineIndex: number
  /** The book the window reads (a note's: its source book), as the service found it (search previews only). */
  bookId?: number
  /** Loaded window bounds — inclusive line indexes. */
  lo: number
  hi: number
  atStart: boolean
  atEnd: boolean
  lines: PreviewLine[]
  /** Where the hit's marked words stand (search previews only). */
  place?: HitPlace
  /** Preview scroll position, preserved across virtual-list unmount/remount. */
  scrollTop: number
}

// Seed window around the matched line + how many lines each edge-load adds.
// The seed is deliberately much larger than a chunk: the scrollbar thumb size is
// clientHeight/scrollHeight, so the bigger the already-loaded window, the less the
// thumb visibly shrinks when a chunk lands (live-tuned — see the 2026-07-20 rework).
const SEED_ABOVE = 12
const SEED_BELOW = 28
const CHUNK = 10
// Cap on loaded lines: each edge-load past it trims the opposite edge, so a preview
// can never accumulate a whole book. Far enough above the seed that trimming only
// kicks in after sustained scrolling, small enough to bound the un-windowed DOM.
const MAX_LINES = 120

export function useFullTextSearchPreview() {
  // Keyed by lineId — stable across streaming flushes and re-sorts of the results array.
  const previews = reactive(new Map<number, PreviewState>())

  const previewOf = (result: FullTextSearchResult) => previews.get(result.lineId)

  function clearPreviews() {
    previews.clear()
  }

  /** The window's lines built for display from one getPreviewWindow answer. */
  function buildLines(st: PreviewState, result: FullTextSearchResult, window: PreviewWindow): PreviewLine[] {
    const anchorsByLine = groupByLine(window.anchors)
    const notesByLine = groupByLine(window.notes)
    // A match in a footnote (issue #13): its source line carries the note's text under it, with the
    // matched words marked - the words the search found are in the note, not the line.
    const hitNoteIndex = st.place?.noteIndex ?? null
    const hitLineId = sourceLineOf(result.lineId)
    const snippet = snippetHtmlOf(result) ?? ''
    return window.lines.map((row) => {
      const notes = notesByLine.get(row.id) ?? []
      const html = highlightFromSnippet(spliceAnchors(landingPointed(st, row.content ?? '', row.id, result), anchorsByLine.get(row.id)), snippet)
      // The end-of-line marker of notes without one goes on last: it holds no text.
      let lineHtml = appendUnmarkedNotesMarker(html, notes)
      if (hitNoteIndex != null && row.id === hitLineId) {
        const body = notes.find((note) => note.noteIndex === hitNoteIndex)?.body
        if (body != null) lineHtml += `<div class="preview-note">${highlightFromSnippet(body, snippet)}</div>`
      }
      return { id: row.id, lineIndex: row.lineIndex, html: lineHtml, notes, block: standsAsBlock(lineHtml) }
    })
  }

  function groupByLine<T extends { lineId: number }>(rows: readonly T[]): Map<number, T[]> {
    const byLine = new Map<number, T[]>()
    for (const row of rows) {
      let list = byLine.get(row.lineId)
      if (!list) byLine.set(row.lineId, (list = []))
      list.push(row)
    }
    return byLine
  }

  /** `count` lines of the preview's book from lineIndex `lo` on - one call. */
  async function fetchLines(st: PreviewState, result: FullTextSearchResult, lo: number, count: number): Promise<PreviewLine[]> {
    return buildLines(st, result, await getPreviewWindow({ bookId: st.bookId ?? 0, fromIndex: lo, count }))
  }

  /** The matched line with the search's own spot (the first highlighted word's raw offset) marked by an
   *  empty element, before any other rewrite - the book view's order. A match in a note has no offset in its line. */
  function landingPointed(st: PreviewState, raw: string, lineId: number, result: FullTextSearchResult): string {
    if (lineId !== result.lineId) return raw
    const offset = st.place?.marks?.[0]
    return offset == null ? raw : withSearchLandingPoint(raw, offset)
  }

  function spliceAnchors(content: string, anchors: WordLinkAnchor[] | undefined): string {
    return anchors?.length ? applyWordLinkAnchors(content, anchors) : content
  }

  /** Load the seed window around the matched line, replacing whatever is loaded. */
  async function seedWindow(st: PreviewState, result: FullTextSearchResult) {
    const [window, place] = await Promise.all([
      getPreviewWindow({ lineId: result.lineId, before: SEED_ABOVE, after: SEED_BELOW }),
      hitPlaceOf(result),
    ])
    st.place = place
    applySeed(st, result, window)
  }

  /** Puts a seed answer in place: the window around the matched line, or - for a line the line
   *  table does not reach (e.g. custom books) - a single-line window over the matched line (its
   *  snippet for a note hit, which has no line row of its own). */
  function applySeed(st: PreviewState, result: FullTextSearchResult, window: PreviewWindow) {
    st.lineIndex = window.lineIndex
    st.bookId = window.bookId
    if (window.singleLine || !window.lines.length) {
      const line = window.lines[0]
      const anchors = window.anchors.filter((a) => a.lineId === line?.id)
      st.lines = [{
        id: result.lineId,
        lineIndex: window.lineIndex,
        html: line
          ? highlightFromSnippet(spliceAnchors(landingPointed(st, line.content, result.lineId, result), anchors), snippetHtmlOf(result) ?? '')
          : snippetHtmlOf(result) ?? '',
        notes: [],
        block: true,
      }]
      st.atStart = true
      st.atEnd = true
      return
    }
    const lo = window.fromIndex
    const count = window.lineIndex + SEED_BELOW - lo + 1
    const lines = buildLines(st, result, window)
    st.lines = lines
    st.lo = lo
    st.hi = lines.length ? lines[lines.length - 1]!.lineIndex : lo - 1
    st.atStart = lo === 0
    st.atEnd = lines.length < count
  }

  async function togglePreview(result: FullTextSearchResult) {
    if (previews.has(result.lineId)) {
      // Close = dispose. The window is cheap to rebuild, so nothing is kept —
      // the next toggle loads a fresh seed around the matched line.
      previews.delete(result.lineId)
      return
    }

    const st: PreviewState = reactive({
      loading: true,
      lineIndex: -1,
      bookId: 0,
      lo: 0,
      hi: -1,
      atStart: false,
      atEnd: false,
      lines: [],
      scrollTop: 0,
    })
    previews.set(result.lineId, st)
    try {
      await seedWindow(st, result)
    } catch (err) {
      console.error('[useFullTextSearchPreview] open failed:', err)
      previews.delete(result.lineId) // let the user retry
    } finally {
      st.loading = false
    }
  }

  /** Prepend up to CHUNK lines above the window. Returns how many lines were added. */
  async function loadAbove(result: FullTextSearchResult): Promise<number> {
    const st = previews.get(result.lineId)
    if (!st || st.loading || st.atStart) return 0
    st.loading = true
    try {
      const lo = Math.max(0, st.lo - CHUNK)
      const count = st.lo - lo
      if (count <= 0) {
        st.atStart = true
        return 0
      }
      const lines = await fetchLines(st, result, lo, count)
      let next = [...lines, ...st.lines]
      if (next.length > MAX_LINES) {
        next = next.slice(0, MAX_LINES)
        st.hi = next[next.length - 1]!.lineIndex
        st.atEnd = false
      }
      st.lines = next
      st.lo = lo
      st.atStart = lo === 0
      return lines.length
    } catch (err) {
      console.error('[useFullTextSearchPreview] loadAbove failed:', err)
      return 0
    } finally {
      st.loading = false
    }
  }

  /** Append up to CHUNK lines below the window. Returns how many lines were added. */
  async function loadBelow(result: FullTextSearchResult): Promise<number> {
    const st = previews.get(result.lineId)
    if (!st || st.loading || st.atEnd) return 0
    st.loading = true
    try {
      const lines = await fetchLines(st, result, st.hi + 1, CHUNK)
      if (lines.length) {
        let next = [...st.lines, ...lines]
        if (next.length > MAX_LINES) {
          next = next.slice(next.length - MAX_LINES)
          st.lo = next[0]!.lineIndex
          st.atStart = false
        }
        st.lines = next
        st.hi = lines[lines.length - 1]!.lineIndex
      }
      if (lines.length < CHUNK) st.atEnd = true
      return lines.length
    } catch (err) {
      console.error('[useFullTextSearchPreview] loadBelow failed:', err)
      return 0
    } finally {
      st.loading = false
    }
  }

  /** Reload the seed window around the matched line — recentering after the
   *  capped window has trimmed the matched line out. */
  async function reseedPreview(result: FullTextSearchResult) {
    const st = previews.get(result.lineId)
    if (!st || st.loading || st.lineIndex < 0) return
    st.loading = true
    try {
      await seedWindow(st, result)
    } catch (err) {
      console.error('[useFullTextSearchPreview] reseed failed:', err)
    } finally {
      st.loading = false
    }
  }

  return { previews, previewOf, togglePreview, loadAbove, loadBelow, reseedPreview, clearPreviews }
}
