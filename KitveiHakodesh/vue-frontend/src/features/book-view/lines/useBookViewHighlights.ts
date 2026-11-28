/**
 * Manages user highlights for the currently open book.
 *
 * Responsibilities:
 * - Load all highlights for the book on mount
 * - Provide per-line highlight lookup for the renderer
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
import { ref, watch } from 'vue'
import { queryUserSettings } from '@/webview-host/userSettingsDb'
import { createHighlightBatchWriter, planApplyHighlight, planClearHighlight } from './highlightEdits'
import { USER_SETTINGS_SQL } from '@/webview-host/userSettingsDb.sql'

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

export function useBookViewHighlights(bookId: number) {
  const highlightsByLine = ref<HighlightsByLine>(new Map())
  const isLoaded = ref(false)

  // ── Load ─────────────────────────────────────────────────────────────────

  async function loadHighlights() {
    isLoaded.value = false
    try {
      const rows = await queryUserSettings<{
        id: number
        bookId: number
        lineId: number
        startOffset: number
        endOffset: number
        colorArgb: number
        createdAt: number
      }>(USER_SETTINGS_SQL.GET_HIGHLIGHTS_FOR_BOOK, [bookId])

      const map: HighlightsByLine = new Map()
      for (const row of rows) {
        const highlight: Highlight = {
          id: row.id,
          bookId: row.bookId,
          lineId: row.lineId,
          startOffset: Number(row.startOffset),
          endOffset: Number(row.endOffset),
          colorArgb: Number(row.colorArgb),
          createdAt: Number(row.createdAt),
        }
        const existing = map.get(highlight.lineId) ?? []
        existing.push(highlight)
        map.set(highlight.lineId, existing)
      }
      highlightsByLine.value = map
    } catch {
      // DB not ready yet — silently skip, will retry when DB becomes available
    } finally {
      isLoaded.value = true
    }
  }

  loadHighlights()

  // ── Per-line lookup (called by renderer for each visible line) ────────────

  function getHighlightsForLine(lineId: number): Highlight[] {
    return highlightsByLine.value.get(lineId) ?? []
  }

  // ── Internal map mutation helpers ─────────────────────────────────────────

  function _removeFromMap(highlight: Highlight) {
    const list = highlightsByLine.value.get(highlight.lineId)
    if (!list) return
    const index = list.findIndex((h) => h.id === highlight.id)
    if (index !== -1) list.splice(index, 1)
    if (list.length === 0) highlightsByLine.value.delete(highlight.lineId)
  }

  function _addToMap(highlight: Highlight) {
    const list = highlightsByLine.value.get(highlight.lineId) ?? []
    list.push(highlight)
    list.sort((a, b) => a.startOffset - b.startOffset)
    highlightsByLine.value.set(highlight.lineId, list)
  }

  function _updateInMap(highlight: Highlight) {
    const list = highlightsByLine.value.get(highlight.lineId)
    if (!list) return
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
      await enqueueEdits(lineId, () =>
        planApplyHighlight(
          [...(highlightsByLine.value.get(lineId) ?? [])],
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

    await enqueueEdits(lineId, () =>
      planClearHighlight(
        [...(highlightsByLine.value.get(lineId) ?? [])],
        bookId, lineId, startOffset, endOffset,
      ),
    )
  }

  return {
    highlightsByLine,
    isLoaded,
    getHighlightsForLine,
    applyHighlight,
    clearHighlight,
    reloadHighlights: loadHighlights,
  }
}
