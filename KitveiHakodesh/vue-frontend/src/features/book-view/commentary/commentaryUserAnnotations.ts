/**
 * The user's notes and highlights on the commentary panels' lines, kept per line beside the
 * text they arrive with (getCommentaryWindow / getCommentaryRows: one call per window) and released
 * with it.
 *
 * Shared by every commentary source of one book view (the followed load and each panel's own
 * one): a line may be held by several at once, so its data is dropped only when the last
 * holder releases it.
 */
import type { UserHighlightRow, UserNoteRow } from '@/webview-host/userSettingsDb'

const NO_NOTES: UserNoteRow[] = []
const NO_HIGHLIGHTS: UserHighlightRow[] = []

export interface CommentaryUserAnnotations {
  /** Writes what arrived with `lineIds`' text (every line, with or without annotations). */
  put(holder: object, lineIds: number[], notes: UserNoteRow[], highlights: UserHighlightRow[]): void
  /** `holder` released these lines' text. */
  release(holder: object, lineIds: number[]): void
  /** True while some source holds the line's text (and with it its notes and highlights). */
  hasUserAnnotations(lineId: number): boolean
  userNotesFor(lineId: number): UserNoteRow[]
  userHighlightsFor(lineId: number): UserHighlightRow[]
  userNoteById(noteId: number): UserNoteRow | undefined
}

export function createCommentaryUserAnnotations(): CommentaryUserAnnotations {
  const notesByLine = new Map<number, UserNoteRow[]>()
  const highlightsByLine = new Map<number, UserHighlightRow[]>()
  const holders = new Map<number, Set<object>>()

  function group<T extends { lineId: number }>(rows: T[]): Map<number, T[]> {
    const byLine = new Map<number, T[]>()
    for (const row of rows) {
      let list = byLine.get(row.lineId)
      if (!list) byLine.set(row.lineId, (list = []))
      list.push(row)
    }
    return byLine
  }

  return {
    put(holder, lineIds, notes, highlights) {
      const notesOf = group(notes)
      const highlightsOf = group(highlights)
      for (const id of lineIds) {
        let set = holders.get(id)
        if (!set) holders.set(id, (set = new Set()))
        set.add(holder)
        notesByLine.set(id, notesOf.get(id) ?? NO_NOTES)
        highlightsByLine.set(id, highlightsOf.get(id) ?? NO_HIGHLIGHTS)
      }
    },
    release(holder, lineIds) {
      for (const id of lineIds) {
        const set = holders.get(id)
        if (!set) continue
        set.delete(holder)
        if (set.size) continue
        holders.delete(id)
        notesByLine.delete(id)
        highlightsByLine.delete(id)
      }
    },
    hasUserAnnotations: (lineId) => holders.has(lineId),
    userNotesFor: (lineId) => notesByLine.get(lineId) ?? NO_NOTES,
    userHighlightsFor: (lineId) => highlightsByLine.get(lineId) ?? NO_HIGHLIGHTS,
    userNoteById: (noteId) => {
      for (const list of notesByLine.values()) for (const note of list) if (note.id === noteId) return note
      return undefined
    },
  }
}
