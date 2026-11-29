/**
 * Manages user highlights for all commentary books visible in the commentary panel.
 *
 * The panel shows lines of many books at once; a line's highlights arrive WITH its text
 * (getCommentaryLineContents, kept in the shared CommentaryUserAnnotations and released with
 * the text). A line edited here keeps its own copy from then on.
 *
 * Writes go to the line's own commentary book (looked up from the current groups), with the
 * same getHighlightsForLine / applyHighlight / clearHighlight API as useBookViewHighlights.
 */
import { ref, watch } from 'vue'
import { getUserHighlightsForLines } from '@/webview-host/userSettingsDb'
import { createHighlightBatchWriter, planApplyHighlight, planClearHighlight } from '../lines/highlightEdits'
import type { Highlight } from '../lines/useBookViewHighlights'
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import type { CommentaryGroup } from './useCommentary'

// Map from lineId → highlights on that line, sorted by startOffset
type HighlightsByLine = Map<number, Highlight[]>

export function useCommentaryHighlights(getGroups: () => CommentaryGroup[], source: CommentaryUserAnnotations) {
  // Lines edited here (or read for an edit before their text landed): their list is ours.
  const highlightsByLine = ref<HighlightsByLine>(new Map())

  // Map from lineId → commentary bookId — the book a new highlight row is written under.
  const lineIdToBookId = new Map<number, number>()
  watch(
    getGroups,
    (groups) => {
      for (const group of groups)
        for (const line of group.lines) if (line.lineId > 0) lineIdToBookId.set(line.lineId, group.bookId)
    },
    { immediate: true },
  )

  // ── Per-line lookup ────────────────────────────────────────────────────────

  function getHighlightsForLine(lineId: number): Highlight[] {
    return highlightsByLine.value.get(lineId) ?? source.userHighlightsFor(lineId)
  }

  /** Before an edit plans against a line: its highlights must be known. Lines whose text never
   *  landed are read first, every such line asked in the same tick in ONE call; null when
   *  nothing is missing, so the edit is queued without an await (one write per selection). */
  let pending: number[] = []
  let pendingRead: Promise<void> | null = null
  function ensureKnown(lineId: number): Promise<void> | null {
    if (highlightsByLine.value.has(lineId) || source.hasUserAnnotations(lineId)) return null
    pending.push(lineId)
    pendingRead ??= Promise.resolve().then(async () => {
      const ids = pending
      pending = []
      pendingRead = null
      const books = [...new Set(ids.map((id) => lineIdToBookId.get(id)).filter((b): b is number => b != null))]
      const rows = await getUserHighlightsForLines(books, ids)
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

  // ── Writes: one transaction per tick (see lines/highlightEdits.ts) ────────

  const enqueueEdits = createHighlightBatchWriter({
    add: (highlight) => {
      const list = own(highlight.lineId)
      list.push(highlight)
      list.sort((a, b) => a.startOffset - b.startOffset)
    },
    update: (highlight) => {
      const list = own(highlight.lineId)
      const index = list.findIndex((h) => h.id === highlight.id)
      if (index !== -1) {
        list[index] = { ...highlight }
        list.sort((a, b) => a.startOffset - b.startOffset)
      }
    },
    remove: (highlight) => {
      const list = own(highlight.lineId)
      const index = list.findIndex((h) => h.id === highlight.id)
      if (index !== -1) list.splice(index, 1)
    },
  })

  // ── Apply / clear ─────────────────────────────────────────────────────────

  async function applyHighlight(lineId: number, startOffset: number, endOffset: number, colorArgb: number): Promise<void> {
    if (startOffset >= endOffset) return
    const commentaryBookId = lineIdToBookId.get(lineId)
    if (commentaryBookId == null) return
    try {
      const known = ensureKnown(lineId)
      if (known) await known
      await enqueueEdits(lineId, () =>
        planApplyHighlight([...getHighlightsForLine(lineId)], commentaryBookId, lineId, startOffset, endOffset, colorArgb),
      )
    } catch (err) {
      console.error('[commentary highlight] error:', err)
      throw err
    }
  }

  async function clearHighlight(lineId: number, startOffset: number, endOffset: number): Promise<void> {
    if (startOffset >= endOffset) return
    const commentaryBookId = lineIdToBookId.get(lineId)
    if (commentaryBookId == null) return
    const known = ensureKnown(lineId)
    if (known) await known
    await enqueueEdits(lineId, () =>
      planClearHighlight([...getHighlightsForLine(lineId)], commentaryBookId, lineId, startOffset, endOffset),
    )
  }

  return {
    getHighlightsForLine,
    applyHighlight,
    clearHighlight,
  }
}
