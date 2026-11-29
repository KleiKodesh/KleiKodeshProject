/**
 * Manages user notes for the currently open book.
 *
 * Loading: a line's notes arrive WITH its text (LineDecorations - one call per window, released
 * with the text). A line edited here keeps its own copy until its text is released; the
 * database has every edit, so the next window brings it back as saved.
 *
 * The export paths (select-all, copy with notes) need the notes of lines whose text never
 * landed: `loadNotesForLines` reads those, awaitably, in chunks.
 *
 * Mutations (create / update / delete) write to the database, then update the in-memory copy.
 */
import { onScopeDispose, ref } from 'vue'
import { addUserNote, deleteUserNote, getUserNotes, updateUserNote } from '@/webview-host/userSettingsDb'
import type { LineDecorations } from './useBookViewLinesTable'

export interface Note {
  id: number
  bookId: number
  lineId: number
  startOffset: number
  endOffset: number
  note: string
  quote: string
  createdAt: number
  updatedAt: number
}

type NotesByLine = Map<number, Note[]>

/** Lines per read on the export path: under SQLite's bound-parameter limit. */
const LOAD_CHUNK = 400

export function useBookViewNotes(bookId: number, source: LineDecorations) {
  // Lines edited here, or read by an export before their text landed: their list is ours
  // until the text is released. Every other line reads `source`.
  const notesByLine = ref<NotesByLine>(new Map())
  // Export reads in flight, per line: a second export awaits the first instead of re-reading.
  const inFlight = new Map<number, Promise<void>>()
  let disposed = false
  onScopeDispose(() => { disposed = true })

  // ── Per-line lookup ────────────────────────────────────────────────────────

  function getNotesForLine(lineId: number): Note[] {
    return notesByLine.value.get(lineId) ?? source.userNotesFor(lineId)
  }

  /** A note by its (globally unique) id - over the loaded lines, never the whole book. */
  function getNoteById(noteId: number): Note | undefined {
    for (const notes of notesByLine.value.values()) {
      const found = notes.find((note) => note.id === noteId)
      if (found) return found
    }
    const fromSource = source.userNoteById(noteId)
    // A line we own was looked up first: its copy wins over the window's.
    return fromSource && !notesByLine.value.has(fromSource.lineId) ? fromSource : undefined
  }

  /**
   * Immediate, awaitable load for the export paths: the notes of every line asked whose text
   * has not landed (a select-all covers lines never rendered). Lines with text already have
   * theirs; lines being read by an earlier export are awaited, not read again.
   */
  async function loadForLines(lineIds: number[]): Promise<void> {
    const ids = lineIds.filter((id) => id > 0 && !notesByLine.value.has(id) && !source.hasUserAnnotations(id))
    const waits = [...new Set(ids.filter((id) => inFlight.has(id)).map((id) => inFlight.get(id)!))]
    const pending = ids.filter((id) => !inFlight.has(id))
    const whole = (async () => {
      for (let i = 0; i < pending.length; i += LOAD_CHUNK) {
        if (disposed) return
        const chunk = pending.slice(i, i + LOAD_CHUNK)
        const rows = await getUserNotes([bookId], chunk)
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

  /** The text of these lines was released: so is our copy (the database has every edit). */
  function forgetLines(lineIds: number[]) {
    for (const id of lineIds) notesByLine.value.delete(id)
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

  async function createNote(
    lineId: number,
    startOffset: number,
    endOffset: number,
    quote: string,
  ): Promise<Note> {
    const row = await addUserNote(bookId, lineId, startOffset, endOffset, quote)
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
    loadNotesForLines: loadForLines,
    forgetLines,
    createNote,
    updateNote,
    deleteNote,
  }
}
