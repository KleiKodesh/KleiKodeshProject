/**
 * Manages user notes for all commentary books visible in the commentary panel.
 *
 * A line's notes arrive WITH its text (getCommentaryLineContents, kept in the shared
 * CommentaryUserAnnotations and released with the text). A line edited here keeps its own
 * copy from then on. The export paths (select-all, copy with notes) read the notes of lines
 * whose text never landed through `loadNotesForLines`.
 *
 * lineIdToBookId comes from getGroups(): a new note is written under its line's own book.
 */
import { onScopeDispose, ref, watch } from 'vue'
import { addUserNote, deleteUserNote, getUserNotes, updateUserNote } from '@/webview-host/userSettingsDb'
import type { Note } from '../lines/useBookViewNotes'
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import type { CommentaryGroup } from './useCommentary'

type NotesByLine = Map<number, Note[]>

/** Lines per read on the export path: under SQLite's bound-parameter limit. */
const LOAD_CHUNK = 400

export function useCommentaryNotes(getGroups: () => CommentaryGroup[], source: CommentaryUserAnnotations) {
  // Lines edited here, or read by an export before their text landed: their list is ours.
  const notesByLine = ref<NotesByLine>(new Map())
  const lineIdToBookId = new Map<number, number>()
  const inFlight = new Map<number, Promise<void>>()
  let disposed = false
  onScopeDispose(() => { disposed = true })

  watch(
    getGroups,
    (groups) => {
      lineIdToBookId.clear()
      for (const group of groups) {
        if (group.bookId <= 0) continue
        for (const line of group.lines) if (line.lineId > 0) lineIdToBookId.set(line.lineId, group.bookId)
      }
      // Our copies of lines no group shows any more are dropped (the database has every edit).
      for (const id of notesByLine.value.keys()) if (!lineIdToBookId.has(id)) notesByLine.value.delete(id)
    },
    { immediate: true },
  )

  /**
   * Immediate, awaitable load for the export paths: the notes of every line asked whose text
   * has not landed. Lines with text already have theirs; lines an earlier export is reading
   * are awaited, not read again. One read per chunk, all books together.
   */
  async function loadNotesForLines(lineIds: number[]): Promise<void> {
    const ids = lineIds.filter((id) =>
      id > 0 && lineIdToBookId.has(id) && !notesByLine.value.has(id) && !source.hasUserAnnotations(id))
    const waits = [...new Set(ids.filter((id) => inFlight.has(id)).map((id) => inFlight.get(id)!))]
    const pending = ids.filter((id) => !inFlight.has(id))
    const whole = (async () => {
      for (let i = 0; i < pending.length; i += LOAD_CHUNK) {
        if (disposed) return
        const chunk = pending.slice(i, i + LOAD_CHUNK)
        const books = [...new Set(chunk.map((id) => lineIdToBookId.get(id)!))]
        const rows = await getUserNotes(books, chunk)
        for (const id of chunk) if (!notesByLine.value.has(id)) notesByLine.value.set(id, [])
        for (const row of rows) addTo(notesByLine.value.get(row.lineId)!, { ...row })
      }
    })()
    for (const id of pending) inFlight.set(id, whole)
    try {
      await Promise.all([whole, ...waits])
    } finally {
      for (const id of pending) if (inFlight.get(id) === whole) inFlight.delete(id)
    }
  }

  // ── Per-line lookup ────────────────────────────────────────────────────────

  function getNotesForLine(lineId: number): Note[] {
    return notesByLine.value.get(lineId) ?? source.userNotesFor(lineId)
  }

  function getNoteById(noteId: number): Note | undefined {
    for (const list of notesByLine.value.values()) {
      const found = list.find((n) => n.id === noteId)
      if (found) return found
    }
    const fromSource = source.userNoteById(noteId)
    return fromSource && !notesByLine.value.has(fromSource.lineId) ? fromSource : undefined
  }

  // ── Internal map helpers ───────────────────────────────────────────────────

  /** The line's list as OUR copy (taken from `source` on the first edit). */
  function own(lineId: number): Note[] {
    let list = notesByLine.value.get(lineId)
    if (!list) {
      list = source.userNotesFor(lineId).map((n) => ({ ...n }))
      notesByLine.value.set(lineId, list)
    }
    return list
  }

  /** Idempotent by note id: a note added twice would render two markers and two endnotes. */
  function addTo(list: Note[], note: Note) {
    const existing = list.findIndex((n) => n.id === note.id)
    if (existing !== -1) list[existing] = note
    else list.push(note)
    list.sort((a, b) => a.startOffset - b.startOffset)
  }

  // ── Mutations ──────────────────────────────────────────────────────────────

  async function createNote(lineId: number, startOffset: number, endOffset: number, quote: string): Promise<Note> {
    const commentaryBookId = lineIdToBookId.get(lineId)
    if (commentaryBookId == null) throw new Error('Unknown lineId')
    const row = await addUserNote(commentaryBookId, lineId, startOffset, endOffset, quote)
    const note: Note = { ...row }
    addTo(own(lineId), note)
    return note
  }

  async function updateNote(note: Note, newText: string): Promise<void> {
    if (note.note === newText) return
    const updatedAt = await updateUserNote(note.id, newText)
    const list = own(note.lineId)
    const index = list.findIndex((n) => n.id === note.id)
    if (index !== -1) list[index] = { ...note, note: newText, updatedAt }
  }

  async function deleteNote(note: Note): Promise<void> {
    await deleteUserNote(note.id)
    const list = own(note.lineId)
    const index = list.findIndex((n) => n.id === note.id)
    if (index !== -1) list.splice(index, 1)
  }

  return {
    getNotesForLine,
    getNoteById,
    loadNotesForLines,
    createNote,
    updateNote,
    deleteNote,
  }
}
