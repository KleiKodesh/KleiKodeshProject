/**
 * Highlight edits shared by the book view and the commentary panel: the overlap rules
 * (plan) and a writer that sends every edit made in the same tick as ONE user-settings
 * transaction.
 *
 * A multi-line selection calls applyHighlight / clearHighlight once per line, all in the
 * same tick. The writer collects those calls, plans each line's edits against the current
 * highlight map, writes them all in one batch (all or nothing), and only then mutates the
 * map - in the same order the per-line code did. On a failed write the map is untouched and
 * every call of that batch rejects.
 */
import { executeUserSettingsBatch, type UserSettingsStatement } from '@/webview-host/userSettingsDb'
import { USER_SETTINGS_SQL } from '@/webview-host/userSettingsDb.sql'
import type { Highlight } from './useBookViewHighlights'

export type HighlightEdit =
  | { kind: 'insert'; bookId: number; lineId: number; startOffset: number; endOffset: number; colorArgb: number; createdAt: number }
  | { kind: 'update'; highlight: Highlight; startOffset: number; endOffset: number; colorArgb: number }
  | { kind: 'delete'; highlight: Highlight }

function insertEdit(bookId: number, lineId: number, startOffset: number, endOffset: number, colorArgb: number): HighlightEdit {
  return { kind: 'insert', bookId, lineId, startOffset, endOffset, colorArgb, createdAt: Date.now() }
}

/**
 * Applying colorArgb to [startOffset, endOffset]: same color merges, other colors are
 * deleted / split / trimmed. Edits in the order the old per-line code wrote them.
 */
export function planApplyHighlight(
  existing: readonly Highlight[], bookId: number, lineId: number,
  startOffset: number, endOffset: number, colorArgb: number,
): HighlightEdit[] {
  const edits: HighlightEdit[] = []
  const overlapping = existing.filter((h) => h.startOffset < endOffset && h.endOffset > startOffset)
  let mergedStart = startOffset
  let mergedEnd = endOffset
  const toDelete: Highlight[] = []

  for (const h of overlapping) {
    if (h.colorArgb === colorArgb) {
      mergedStart = Math.min(mergedStart, h.startOffset)
      mergedEnd = Math.max(mergedEnd, h.endOffset)
      toDelete.push(h)
    } else if (h.startOffset >= startOffset && h.endOffset <= endOffset) {
      toDelete.push(h)
    } else if (h.startOffset < startOffset && h.endOffset > endOffset) {
      toDelete.push(h)
      edits.push(insertEdit(bookId, lineId, h.startOffset, startOffset, h.colorArgb))
      edits.push(insertEdit(bookId, lineId, endOffset, h.endOffset, h.colorArgb))
    } else if (h.startOffset < startOffset) {
      edits.push({ kind: 'update', highlight: h, startOffset: h.startOffset, endOffset: startOffset, colorArgb: h.colorArgb })
    } else {
      edits.push({ kind: 'update', highlight: h, startOffset: endOffset, endOffset: h.endOffset, colorArgb: h.colorArgb })
    }
  }
  for (const h of toDelete) edits.push({ kind: 'delete', highlight: h })
  edits.push(insertEdit(bookId, lineId, mergedStart, mergedEnd, colorArgb))
  return edits
}

/** Erasing [startOffset, endOffset] whatever the color: delete / split / trim. */
export function planClearHighlight(
  existing: readonly Highlight[], bookId: number, lineId: number,
  startOffset: number, endOffset: number,
): HighlightEdit[] {
  const edits: HighlightEdit[] = []
  const overlapping = existing.filter((h) => h.startOffset < endOffset && h.endOffset > startOffset)
  for (const h of overlapping) {
    if (h.startOffset >= startOffset && h.endOffset <= endOffset) {
      edits.push({ kind: 'delete', highlight: h })
    } else if (h.startOffset < startOffset && h.endOffset > endOffset) {
      edits.push({ kind: 'delete', highlight: h })
      edits.push(insertEdit(bookId, lineId, h.startOffset, startOffset, h.colorArgb))
      edits.push(insertEdit(bookId, lineId, endOffset, h.endOffset, h.colorArgb))
    } else if (h.startOffset < startOffset) {
      edits.push({ kind: 'update', highlight: h, startOffset: h.startOffset, endOffset: startOffset, colorArgb: h.colorArgb })
    } else {
      edits.push({ kind: 'update', highlight: h, startOffset: endOffset, endOffset: h.endOffset, colorArgb: h.colorArgb })
    }
  }
  return edits
}

function toStatement(edit: HighlightEdit): UserSettingsStatement {
  switch (edit.kind) {
    case 'insert':
      return { sql: USER_SETTINGS_SQL.INSERT_HIGHLIGHT, params: [edit.bookId, edit.lineId, edit.startOffset, edit.endOffset, edit.colorArgb, edit.createdAt] }
    case 'update':
      return { sql: USER_SETTINGS_SQL.UPDATE_HIGHLIGHT, params: [edit.startOffset, edit.endOffset, edit.colorArgb, edit.highlight.id] }
    case 'delete':
      return { sql: USER_SETTINGS_SQL.DELETE_HIGHLIGHT, params: [edit.highlight.id] }
  }
}

/** The highlight map's mutations, owned by the composable. */
export interface HighlightMapMutations {
  add(highlight: Highlight): void
  update(highlight: Highlight): void
  remove(highlight: Highlight): void
}

interface QueuedCall {
  lineId: number
  /** Plans against the map as it is when the batch is written. */
  plan: () => HighlightEdit[]
  resolve: () => void
  reject: (err: unknown) => void
}

/**
 * Returns `enqueue(lineId, plan)`: calls made in the same tick are written as one batch.
 * Batches run one after another; a line appearing twice in a tick goes into a following
 * batch, so its second plan sees the first one's result.
 */
export function createHighlightBatchWriter(map: HighlightMapMutations) {
  let queued: QueuedCall[] = []
  let flushScheduled = false
  let chain: Promise<void> = Promise.resolve()

  async function writeChunk(chunk: QueuedCall[]): Promise<void> {
    let plans: HighlightEdit[][]
    try {
      plans = chunk.map((call) => call.plan())
      const edits = plans.flat()
      const ids = await executeUserSettingsBatch(edits.map(toStatement))
      edits.forEach((edit, i) => {
        if (edit.kind === 'insert') {
          map.add({
            id: ids[i] ?? 0, bookId: edit.bookId, lineId: edit.lineId,
            startOffset: edit.startOffset, endOffset: edit.endOffset,
            colorArgb: edit.colorArgb, createdAt: edit.createdAt,
          })
        } else if (edit.kind === 'update') {
          map.update({ ...edit.highlight, startOffset: edit.startOffset, endOffset: edit.endOffset, colorArgb: edit.colorArgb })
        } else {
          map.remove(edit.highlight)
        }
      })
    } catch (err) {
      for (const call of chunk) call.reject(err)
      return
    }
    for (const call of chunk) call.resolve()
  }

  function flush() {
    flushScheduled = false
    const calls = queued
    queued = []
    // Split so no chunk holds the same line twice.
    const chunks: QueuedCall[][] = []
    let current: QueuedCall[] = []
    let lines = new Set<number>()
    for (const call of calls) {
      if (lines.has(call.lineId)) {
        chunks.push(current)
        current = []
        lines = new Set()
      }
      current.push(call)
      lines.add(call.lineId)
    }
    if (current.length) chunks.push(current)
    for (const chunk of chunks) chain = chain.then(() => writeChunk(chunk))
  }

  return function enqueue(lineId: number, plan: () => HighlightEdit[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      queued.push({ lineId, plan, resolve, reject })
      if (!flushScheduled) {
        flushScheduled = true
        queueMicrotask(flush)
      }
    })
  }
}
