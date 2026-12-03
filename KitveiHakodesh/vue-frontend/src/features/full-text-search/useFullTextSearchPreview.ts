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
import { getLineContents, getLinePosition, getLineNotesForLines, getLinesPaged, getWordLinkAnchorsForLines } from '@/webview-host/seforimApi'
import { appendUnmarkedNotesMarker } from '@/features/book-view/lines/lineNotes'
import type { LineNote } from '@/webview-host/queries.types'
import type { WordLinkAnchor } from '@/webview-host/queries.types'
import { highlightFromSnippet, withSearchLandingPoint } from '@/features/book-view/lines/useBookViewLineRenderer'
import { applyWordLinkAnchors } from '@/features/book-view/lines/wordLinkAnchors'
import { standsAsBlock } from '@/features/book-view/lines/lineStandsAsBlock'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { decodeNoteLine, isNoteId, sourceBookOf, sourceLineOf } from './noteIds'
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
  /** Matched line's 0-based index within its book (row offset in getLinesPaged). */
  lineIndex: number
  /** Loaded window bounds — inclusive line indexes. */
  lo: number
  hi: number
  atStart: boolean
  atEnd: boolean
  lines: PreviewLine[]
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

  async function fetchLines(result: FullTextSearchResult, lo: number, count: number): Promise<PreviewLine[]> {
    const rows = await getLinesPaged(sourceBookOf(result.bookId), count, lo)  // a note previews its source book
    // Word-level link anchors for the fetched window — one batched call, [] on
    // schema-v1 DBs (probe short-circuits inside seforimApi). Best-effort: the
    // preview renders fine without them.
    const ids = rows.map((row) => row.id)
    const [anchorsByLine, notesByLine] = await Promise.all([fetchAnchors(ids), fetchNotes(ids)])
    // A footnote hit (issue #13): its source line carries the note's text under it, with the
    // matched words marked - the words the search found are in the note, not the line.
    const hitNote = decodeNoteLine(result.lineId)
    const snippet = snippetHtmlOf(result) ?? ''
    return rows.map((row) => {
      const notes = notesByLine.get(row.id) ?? []
      const html = highlightFromSnippet(spliceAnchors(landingPointed(row.content ?? '', row.id, result), anchorsByLine.get(row.id)), snippet)
      // The end-of-line marker of notes without one goes on last: it holds no text.
      let lineHtml = appendUnmarkedNotesMarker(html, notes)
      if (hitNote && row.id === hitNote.sourceLineId) {
        const body = notes.find((note) => note.noteIndex === hitNote.noteIndex)?.body
        if (body != null) lineHtml += `<div class="preview-note">${highlightFromSnippet(body, snippet)}</div>`
      }
      return { id: row.id, lineIndex: row.lineIndex, html: lineHtml, notes, block: standsAsBlock(lineHtml) }
    })
  }

  /** Inline notes for the fetched window - one batched call, [] on DBs without line_note. */
  async function fetchNotes(lineIds: number[]): Promise<Map<number, LineNote[]>> {
    const byLine = new Map<number, LineNote[]>()
    if (!lineIds.length) return byLine
    try {
      for (const row of await getLineNotesForLines(lineIds)) {
        let list = byLine.get(row.lineId)
        if (!list) byLine.set(row.lineId, (list = []))
        list.push(row)
      }
    } catch { /* best-effort */ }
    return byLine
  }

  async function fetchAnchors(lineIds: number[]): Promise<Map<number, WordLinkAnchor[]>> {
    const byLine = new Map<number, WordLinkAnchor[]>()
    if (!lineIds.length) return byLine
    try {
      for (const row of await getWordLinkAnchorsForLines(lineIds)) {
        let list = byLine.get(row.lineId)
        if (!list) byLine.set(row.lineId, (list = []))
        list.push(row)
      }
    } catch { /* best-effort */ }
    return byLine
  }

  /** The matched line with the search's own spot (the first highlighted word's raw offset) marked by an
   *  empty element, before any other rewrite - the book view's order. A note hit has no offset in its line. */
  function landingPointed(raw: string, lineId: number, result: FullTextSearchResult): string {
    if (lineId !== result.lineId || isNoteId(result.lineId)) return raw
    const offset = result.snippetMarks?.[0]
    return offset == null ? raw : withSearchLandingPoint(raw, offset)
  }

  function spliceAnchors(content: string, anchors: WordLinkAnchor[] | undefined): string {
    return anchors?.length ? applyWordLinkAnchors(content, anchors) : content
  }

  /** Load the seed window around the matched line, replacing whatever is loaded. */
  async function seedWindow(st: PreviewState, result: FullTextSearchResult) {
    const lo = Math.max(0, st.lineIndex - SEED_ABOVE)
    const count = st.lineIndex + SEED_BELOW - lo + 1
    const lines = await fetchLines(result, lo, count)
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
      lo: 0,
      hi: -1,
      atStart: false,
      atEnd: false,
      lines: [],
      scrollTop: 0,
    })
    previews.set(result.lineId, st)
    try {
      st.lineIndex = (await getLinePosition(sourceLineOf(result.lineId)))?.lineIndex ?? -1
      if (st.lineIndex >= 0) await seedWindow(st, result)
      if (!st.lines.length) {
        // Line not reachable through the line table (e.g. custom books) — fall
        // back to a fixed single-line window over the full matched line. A note hit has
        // no line row of its own: its snippet stands in.
        const contents = isNoteId(result.lineId) ? [] : await getLineContents([result.lineId])
        const content = contents[0]?.content
        const anchorsByLine = content != null ? await fetchAnchors([result.lineId]) : new Map<number, WordLinkAnchor[]>()
        st.lines = [{
          id: result.lineId,
          lineIndex: st.lineIndex,
          html: content != null
            ? highlightFromSnippet(spliceAnchors(landingPointed(content, result.lineId, result), anchorsByLine.get(result.lineId)), snippetHtmlOf(result) ?? '')
            : snippetHtmlOf(result) ?? '',
          notes: [],
          block: true,
        }]
        st.atStart = true
        st.atEnd = true
      }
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
      const lines = await fetchLines(result, lo, count)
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
      const lines = await fetchLines(result, st.hi + 1, CHUNK)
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
