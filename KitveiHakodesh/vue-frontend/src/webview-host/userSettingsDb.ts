/**
 * The user's annotations - highlights, notes and bookmarks - in user_settings.db, through the
 * service's plain commands. Core owns the database and every query; the page sends data only.
 */

import { serviceCall } from './serviceClient'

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

/** A new, empty note on a range of a line; Core sets its id and times. */
export function addUserNote(bookId: number, lineId: number, startOffset: number, endOffset: number, quote: string): Promise<UserNoteRow> {
  return serviceCall<UserNoteRow>('addUserNote', { bookId, lineId, startOffset, endOffset, quote })
}

/** Replaces a note's text; returns its new update time. */
export async function updateUserNote(id: number, text: string): Promise<number> {
  return (await serviceCall<{ updatedAt: number }>('updateUserNote', { id, text })).updatedAt
}

export async function deleteUserNote(id: number): Promise<void> {
  await serviceCall('deleteUserNote', { id })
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
