/**
 * The user's annotations - highlights, notes and bookmarks - in user_settings.db, through the
 * service's plain commands. Core owns the database and every query; the page sends data only.
 */

import { shallowRef } from 'vue'
import { serviceCall } from './serviceClient'

/** Rises after every note added, edited or deleted here (any book, any window): lists of notes
 *  (the book view's notes tab) read again when it moves. */
export const userNotesRevision = shallowRef(0)

export interface UserHighlightRow {
  id: number
  bookId: number
  lineId: number
  startOffset: number
  endOffset: number
  colorArgb: number
  createdAt: number
}

/** One highlight change; all changes of one call are written in one transaction. */
export type UserHighlightEdit =
  | { kind: 'insert'; bookId: number; lineId: number; startOffset: number; endOffset: number; colorArgb: number; createdAt: number }
  | { kind: 'update'; id: number; startOffset: number; endOffset: number; colorArgb: number }
  | { kind: 'delete'; id: number }

export interface UserNoteRow {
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

export interface UserBookmarkRow {
  bookmarkId: number
  lineId: number
  lineIndex: number
  letterOffset: number | null
  selectionLetterCount: number | null
  label: string
  tocPath: string | null
  snippet: string | null
  pdfTop: number | null
}

/** The highlights of the given books, by line then start. */
export async function getUserHighlights(bookIds: number[]): Promise<UserHighlightRow[]> {
  if (bookIds.length === 0) return []
  return (await serviceCall<{ highlights: UserHighlightRow[] }>('getUserHighlights', { bookIds })).highlights
}

/** The highlights on the given lines (global ids) of the given books. */
export async function getUserHighlightsForLines(bookIds: number[], lineIds: number[]): Promise<UserHighlightRow[]> {
  if (bookIds.length === 0 || lineIds.length === 0) return []
  return (await serviceCall<{ highlights: UserHighlightRow[] }>('getUserHighlightsForLines', { bookIds, lineIds })).highlights
}

/** All edits in ONE transaction: all apply or none (throws, nothing changed). Per edit, the new
 *  id of an insert, 0 otherwise. Empty list = no call. */
export async function applyUserHighlightEdits(edits: UserHighlightEdit[]): Promise<number[]> {
  if (edits.length === 0) return []
  return (await serviceCall<{ ids: number[] }>('applyUserHighlightEdits', { edits })).ids
}

/** The notes on the given lines (global ids) of the given books. */
export async function getUserNotes(bookIds: number[], lineIds: number[]): Promise<UserNoteRow[]> {
  if (bookIds.length === 0 || lineIds.length === 0) return []
  return (await serviceCall<{ notes: UserNoteRow[] }>('getUserNotes', { bookIds, lineIds })).notes
}

/** Every note of one book, in reading order (line, then place in the line). */
export async function getUserBookNotes(bookId: number): Promise<UserNoteRow[]> {
  return (await serviceCall<{ notes: UserNoteRow[] }>('getUserBookNotes', { bookId })).notes
}

/** One row of the notes and highlights list (every book): a note, or a highlight with its line's HTML. */
export interface UserAnnotationListRow {
  id: number
  bookId: number
  bookTitle: string
  lineId: number
  startOffset: number
  endOffset: number
  note: string
  quote: string
  colorArgb: number
  lineContent: string
  createdAt: number
  updatedAt: number
}

export interface UserAnnotationListPage {
  rows: UserAnnotationListRow[]
  total: number
  /** Highlights: the colors in use. */
  colors: number[]
}

export interface UserAnnotationListQuery {
  kind: 'notes' | 'highlights'
  /** Notes: words in the note or its quote. */
  search?: string
  /** Highlights: one color, or null for all. */
  color?: number | null
  /** Creation time range in ms; to 0 = no end. */
  from: number
  to: number
  offset: number
  limit: number
}

/** One page of the notes or highlights of every book, newest first - only that page is read. */
export async function getUserAnnotationListPage(query: UserAnnotationListQuery): Promise<UserAnnotationListPage> {
  return serviceCall<UserAnnotationListPage>('getUserAnnotationListPage', { ...query, search: query.search ?? '', color: query.color ?? null })
}

/** A new, empty note on a range of a line; Core sets its id and times. */
export async function addUserNote(bookId: number, lineId: number, startOffset: number, endOffset: number, quote: string): Promise<UserNoteRow> {
  const row = await serviceCall<UserNoteRow>('addUserNote', { bookId, lineId, startOffset, endOffset, quote })
  userNotesRevision.value++
  return row
}

/** Replaces a note's text; returns its new update time. */
export async function updateUserNote(id: number, text: string): Promise<number> {
  const updatedAt = (await serviceCall<{ updatedAt: number }>('updateUserNote', { id, text })).updatedAt
  userNotesRevision.value++
  return updatedAt
}

export async function deleteUserNote(id: number): Promise<void> {
  await serviceCall('deleteUserNote', { id })
  userNotesRevision.value++
}

/** The bookmarks of one owner (a book id as text, or `pdf:<path>`). */
export async function getUserBookmarks(owner: string): Promise<UserBookmarkRow[]> {
  return (await serviceCall<{ bookmarks: UserBookmarkRow[] }>('getUserBookmarks', { owner })).bookmarks
}

/** One owner's deletes and adds/replacements in ONE transaction. Nothing to do = no call. */
export async function applyUserBookmarkEdits(owner: string, deleteIds: number[], upserts: UserBookmarkRow[]): Promise<void> {
  if (deleteIds.length === 0 && upserts.length === 0) return
  await serviceCall('applyUserBookmarkEdits', { owner, deleteIds, upserts })
}

/** Otzaria's notes file: in use for this library (notes shared with Otzaria), and how many of
 *  our notes could still move into it. */
export interface OtzariaNotesState {
  shared: boolean
  notesToMove: number
}

export async function getOtzariaNotesState(): Promise<OtzariaNotesState> {
  return serviceCall<OtzariaNotesState>('getOtzariaNotesState', {})
}

/** Moves our notes of main-library books into Otzaria's file; returns how many moved. */
export async function moveNotesToOtzaria(): Promise<number> {
  const result = await serviceCall<{ moved: number }>('moveNotesToOtzaria', {})
  userNotesRevision.value++
  return result.moved
}

/** Deletes our old notes of main-library books instead of moving them to Otzaria. */
export async function discardNotesNotInOtzaria(): Promise<void> {
  await serviceCall('discardNotesNotInOtzaria', {})
  userNotesRevision.value++
}
