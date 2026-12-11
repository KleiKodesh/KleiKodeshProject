/**
 * Notebooks: the book's notebook file, and editing an open .docx through FastDocView (Core
 * FastDocViewOpenDocuments.Editing + NotebookFiles; one Dispatcher case per op).
 */
import { serviceCall } from './serviceClient'
import type { FastDocViewSummary } from './fastDocViewApi'

export interface NotebookFile {
  path: string
  exists: boolean
}

/** The document after an edit: lay it out again from `blockCount`; the caret goes in `caretBlock` (-1: nothing changed). */
export interface FastDocViewEditResult {
  blockCount: number
  caretBlock: number
  hasEdits: boolean
  canUndo: boolean
  canRedo: boolean
  /** `start`: unsaved edits of an earlier session were recovered. */
  recovered: boolean
  /** `start`: unsaved edits of an earlier session were dropped (the file was changed outside since). */
  droppedEdits: boolean
}

/** A save: the saved file opened again, or `changedOutside` (nothing written, the edits kept: ask the user). */
export interface FastDocViewSaveResult {
  summary: FastDocViewSummary | null
  changedOutside: boolean
  /** `overwrite` refused: the file's images, lists or styles changed too (only taking the file's version is left). */
  cannotOverwrite: boolean
  /** Undo goes on across the save (false: the saved file differed, undo starts anew). */
  historyKept: boolean
}

/** The service's error when the file changed on disk while unsaved edits are held (the copy stays open). */
export const FAST_DOC_VIEW_CHANGED_OUTSIDE = 'FastDocViewChangedOutside'
/** The service's error when a save could not write the file: Word holds it without sharing (try again later). */
export const FAST_DOC_VIEW_FILE_BUSY = 'FastDocViewFileBusy'

export type FastDocViewEditAction =
  /** revert: the unsaved edits are dropped and the document closed (the user took the file's version); open it again */
  | { action: 'start' | 'undo' | 'redo' | 'flush' | 'revert' }
  /** continuesUndoStep: the typing goes on, one undo step takes this edit back with the ones before it */
  | { action: 'text'; block: number; offset: number; length: number; text: string; continuesUndoStep?: boolean }
  | { action: 'split'; block: number; offset: number }
  | { action: 'join'; block: number }
  /** paste / typing over a selection: [block offset, endBlock endOffset) becomes `lines`, one paragraph each, one undo step */
  | { action: 'replace'; block: number; offset: number; endBlock: number; endOffset: number; lines: string[] }

/** The book's notebook under `folder` (the catalog's folders, the book's title); `create` makes it (folders + empty notebook). */
export async function notebookFile(folder: string, categoryPath: string[], title: string, create: boolean): Promise<NotebookFile> {
  return (await serviceCall<NotebookFile>('notebookFile', { folder, categoryPath, title, create }))!
}

export async function fastDocViewEdit(documentId: string, edit: FastDocViewEditAction): Promise<FastDocViewEditResult> {
  return (await serviceCall<FastDocViewEditResult>('fastDocViewEdit', { documentId, block: 0, offset: 0, length: 0, ...edit }))!
}

/** The paragraph's text as edit offsets count it (its runs' texts; a tab '\t', a line break '\n'). */
export async function fastDocViewParagraphText(documentId: string, block: number): Promise<string> {
  return (await serviceCall<string>('fastDocViewParagraphText', { documentId, block })) ?? ''
}

/**
 * Writes the edits into the file; the reply holds the saved file opened again (a new document id), or `changedOutside`
 * when the file changed on disk since it was opened (`overwrite` writes over it anyway: the user chose their version).
 */
export async function fastDocViewSaveEdits(documentId: string, overwrite = false): Promise<FastDocViewSaveResult> {
  return (await serviceCall<FastDocViewSaveResult>('fastDocViewSaveEdits', { documentId, overwrite }))!
}
