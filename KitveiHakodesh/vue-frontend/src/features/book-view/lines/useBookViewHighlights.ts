/**
 * Manages user highlights for the currently open book.
 *
 * Responsibilities:
 * - Per-line lookup for the renderer: the highlights that arrived WITH the line's text
 *   (LineDecorations, one call per window, released with the text); a line edited here
 *   keeps its own copy until its text is released
 * - Apply a highlight to a selection (handles overlaps: merge / recolor)
 * - Clear a highlight from a selection (handles partial overlap: trim / split)
 * - Persist all mutations to user_settings.db via userSettingsDb.ts
 *
 * Highlight overlap rules when APPLYING a color to range [newStart, newEnd]:
 *   - Existing highlight fully inside new range      → delete existing, new covers it
 *   - Existing highlight fully covers new range      → split into left stub + right stub, new fills gap
 *   - Existing highlight partially overlaps on left  → trim its end to newStart
 *   - Existing highlight partially overlaps on right → trim its start to newEnd
 *   - Existing highlight has SAME color              → merge (extend to cover both)
 *
 * Clear rules when ERASING range [newStart, newEnd]:
 *   - Existing highlight fully inside erased range   → delete
 *   - Existing highlight fully covers erased range   → split into left stub + right stub
 *   - Existing highlight partially overlaps on left  → trim its end to newStart
 *   - Existing highlight partially overlaps on right → trim its start to newEnd
 */
import { ref } from 'vue'
import { getUserHighlightsForLines } from '@/webview-host/userSettingsDb'
import type { LineDecorations } from './useBookViewLinesTable'
import { createHighlightBatchWriter, planApplyHighlight, planClearHighlight } from './highlightEdits'

export interface Highlight {
  id: number
  bookId: number
  lineId: number
  startOffset: number
  endOffset: number
  colorArgb: number
  createdAt: number
}

// Map from lineId → highlights on that line, sorted by startOffset
type HighlightsByLine = Map<number, Highlight[]>

export function useBookViewHighlights(bookId: number, source: LineDecorations) {
  // Lines edited here (or read for an edit before their text landed): their list is ours
  // from then on, until the text is released. Every other line reads `source`.
  const highlightsByLine = ref<HighlightsByLine>(new Map())

  // ── Per-line lookup (called by renderer for each visible line) ────────────

  function getHighlightsForLine(lineId: number): Highlight[] {
    return highlightsByLine.value.get(lineId) ?? source.userHighlightsFor(lineId)
  }

  /** Before an edit plans against a line: its highlights must be known. A line whose text
   *  never landed (a select-all over unloaded lines) is read first - every such line asked
   *  in the same tick in ONE call. Null when nothing is missing, so the caller queues its
   *  edit without an await and a multi-line selection stays one write (highlightEdits.ts). */
  let pendingIds: number[] = []
  let pendingRead: Promise<void> | null = null
  function ensureKnown(lineId: number): Promise<void> | null {
    if (highlightsByLine.value.has(lineId) || source.hasUserAnnotations(lineId)) return null
    pendingIds.push(lineId)
    pendingRead ??= Promise.resolve().then(async () => {
      const ids = pendingIds
      pendingIds = []
      pendingRead = null
      const rows = await getUserHighlightsForLines([bookId], ids)
      for (const id of ids) if (!highlightsByLine.value.has(id)) highlightsByLine.value.set(id, [])
      for (const row of rows) {
        const list = highlightsByLine.value.get(row.lineId)!
        if (!list.some((h) => h.id === row.id)) list.push({ ...row })
      }
      for (const id of ids) highlightsByLine.value.get(id)!.sort((x, y) => x.startOffset - y.startOffset)
    })
    return pendingRead
  }

  /** The line's list as OUR copy (taken from `source` on the first edit). */
  function own(lineId: number): Highlight[] {
    let list = highlightsByLine.value.get(lineId)
    if (!list) {
      list = source.userHighlightsFor(lineId).map((h) => ({ ...h }))
      highlightsByLine.value.set(lineId, list)
    }
    return list
  }

  /** The text of these lines was released: so is our copy (the database has every edit). */
  function forgetLines(lineIds: number[]) {
    for (const id of lineIds) highlightsByLine.value.delete(id)
  }

  // ── Internal map mutation helpers ─────────────────────────────────────────

  function _removeFromMap(highlight: Highlight) {
    const list = own(highlight.lineId)
    const index = list.findIndex((h) => h.id === highlight.id)
    if (index !== -1) list.splice(index, 1)
  }

  function _addToMap(highlight: Highlight) {
    const list = own(highlight.lineId)
    list.push(highlight)
    list.sort((a, b) => a.startOffset - b.startOffset)
  }

  function _updateInMap(highlight: Highlight) {
    const list = own(highlight.lineId)
    const index = list.findIndex((h) => h.id === highlight.id)
    if (index !== -1) {
      list[index] = { ...highlight }
      list.sort((a, b) => a.startOffset - b.startOffset)
    }
  }

  // ── Writes: one transaction per tick (see highlightEdits.ts) ─────────────

  const enqueueEdits = createHighlightBatchWriter({
    add: _addToMap,
    update: _updateInMap,
    remove: _removeFromMap,
  })

  // ── Apply highlight ───────────────────────────────────────────────────────

  /**
   * Apply colorArgb to the range [startOffset, endOffset] on lineId.
   * Handles overlapping existing highlights: merges same-color, trims/splits
   * different-color highlights that overlap the new range.
   */
  async function applyHighlight(
    lineId: number,
    startOffset: number,
    endOffset: number,
    colorArgb: number,
  ): Promise<void> {
    if (startOffset >= endOffset) return

    try {
      const known = ensureKnown(lineId)
      if (known) await known
      await enqueueEdits(lineId, () =>
        planApplyHighlight(
          [...getHighlightsForLine(lineId)],
          bookId, lineId, startOffset, endOffset, colorArgb,
        ),
      )
    } catch (err) {
      console.error('[highlight] error:', err)
      throw err
    }
  }

  // ── Clear highlight ───────────────────────────────────────────────────────

  /**
   * Remove all highlights (regardless of color) in [startOffset, endOffset] on lineId.
   * Highlights that partially overlap are trimmed; highlights fully covered are deleted;
   * highlights that fully span the erased range are split into two stubs.
   */
  async function clearHighlight(
    lineId: number,
    startOffset: number,
    endOffset: number,
  ): Promise<void> {
    if (startOffset >= endOffset) return

    const known = ensureKnown(lineId)
    if (known) await known
    await enqueueEdits(lineId, () =>
      planClearHighlight(
        [...getHighlightsForLine(lineId)],
        bookId, lineId, startOffset, endOffset,
      ),
    )
  }

  return {
    getHighlightsForLine,
    applyHighlight,
    clearHighlight,
    forgetLines,
  }
}
