/**
 * Manages user highlights for all commentary books visible in the commentary panel.
 *
 * Unlike useBookViewHighlights (which loads highlights for a single book by id),
 * the commentary panel shows lines from many different books simultaneously — each
 * CommentaryGroup has its own bookId and its own set of lineIds. Highlights must
 * be stored and looked up using the commentary book's bookId, not the parent book's id.
 *
 * This composable:
 * - Loads highlights lazily per commentary bookId as groups become visible
 * - Maintains a single combined Map<lineId, Highlight[]> across all loaded books
 * - Exposes the same getHighlightsForLine / applyHighlight / clearHighlight API
 *   as useBookViewHighlights so the renderer and copy menu can use it identically
 * - Routes applyHighlight and clearHighlight to the correct commentary bookId by
 *   looking up which book owns the given lineId in the current groups
 */
import { ref, watch } from 'vue'
import { queryUserSettings } from '@/webview-host/userSettingsDb'
import { createHighlightBatchWriter, planApplyHighlight, planClearHighlight } from '../lines/highlightEdits'
import { USER_SETTINGS_SQL } from '@/webview-host/userSettingsDb.sql'
import type { Highlight } from '../lines/useBookViewHighlights'
import type { CommentaryGroup } from './useCommentary'

// Map from lineId → highlights on that line, sorted by startOffset
type HighlightsByLine = Map<number, Highlight[]>

export function useCommentaryHighlights(getGroups: () => CommentaryGroup[]) {
  const highlightsByLine = ref<HighlightsByLine>(new Map())

  // Track which bookIds have already been loaded so we don't re-fetch
  const loadedBookIds = new Set<number>()

  // Map from lineId → commentary bookId — needed so applyHighlight / clearHighlight
  // know which bookId to pass to the DB when writing a new row
  const lineIdToBookId = new Map<number, number>()

  // ── Load ──────────────────────────────────────────────────────────────────

  async function loadHighlightsForBooks(commentaryBookIds: number[]): Promise<void> {
    const newIds = commentaryBookIds.filter((id) => !loadedBookIds.has(id))
    if (!newIds.length) return
    for (const id of newIds) loadedBookIds.add(id)
    try {
      const rows = await queryUserSettings<{
        id: number
        bookId: number
        lineId: number
        startOffset: number
        endOffset: number
        colorArgb: number
        createdAt: number
      }>(USER_SETTINGS_SQL.GET_HIGHLIGHTS_FOR_BOOKS(newIds.length), newIds)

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
        _addToMap(highlight)
      }
    } catch {
      // DB not ready — silently skip; the watch below will re-run when groups change
      for (const id of newIds) loadedBookIds.delete(id)
    }
  }

  // When the visible groups change, load highlights for any newly seen commentary books.
  // All new bookIds from one groups update are batched into a single IN(...) query —
  // a section click can surface hundreds of commentary books at once, and one query
  // per book previously flooded the bridge with hundreds of concurrent requests.
  watch(
    getGroups,
    (groups) => {
      const newBookIds: number[] = []
      for (const group of groups) {
        // Register lineIds for this group so applyHighlight knows the bookId even
        // before the async load completes, then kick off the load if not yet done.
        for (const line of group.lines) {
          if (line.lineId > 0) lineIdToBookId.set(line.lineId, group.bookId)
        }
        if (group.bookId > 0 && !loadedBookIds.has(group.bookId) && !newBookIds.includes(group.bookId)) {
          newBookIds.push(group.bookId)
        }
      }
      if (newBookIds.length) void loadHighlightsForBooks(newBookIds)
    },
    { immediate: true },
  )

  // ── Per-line lookup ────────────────────────────────────────────────────────

  function getHighlightsForLine(lineId: number): Highlight[] {
    return highlightsByLine.value.get(lineId) ?? []
  }

  // ── Internal map mutation helpers ──────────────────────────────────────────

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

  // ── Writes: one transaction per tick (see lines/highlightEdits.ts) ────────

  const enqueueEdits = createHighlightBatchWriter({
    add: _addToMap,
    update: _updateInMap,
    remove: _removeFromMap,
  })

  // ── Apply highlight ────────────────────────────────────────────────────────

  async function applyHighlight(
    lineId: number,
    startOffset: number,
    endOffset: number,
    colorArgb: number,
  ): Promise<void> {
    if (startOffset >= endOffset) return

    const commentaryBookId = lineIdToBookId.get(lineId)
    if (commentaryBookId == null) return

    try {
      await enqueueEdits(lineId, () =>
        planApplyHighlight(
          [...(highlightsByLine.value.get(lineId) ?? [])],
          commentaryBookId, lineId, startOffset, endOffset, colorArgb,
        ),
      )
    } catch (err) {
      console.error('[commentary highlight] error:', err)
      throw err
    }
  }

  // ── Clear highlight ────────────────────────────────────────────────────────

  async function clearHighlight(
    lineId: number,
    startOffset: number,
    endOffset: number,
  ): Promise<void> {
    if (startOffset >= endOffset) return

    const commentaryBookId = lineIdToBookId.get(lineId)
    if (commentaryBookId == null) return

    await enqueueEdits(lineId, () =>
      planClearHighlight(
        [...(highlightsByLine.value.get(lineId) ?? [])],
        commentaryBookId, lineId, startOffset, endOffset,
      ),
    )
  }

  return {
    getHighlightsForLine,
    applyHighlight,
    clearHighlight,
  }
}
